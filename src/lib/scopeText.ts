/**
 * src/lib/scopeText.ts
 *
 * Free-text boxes (Scope of Work, Terms, Internal Notes) hold plain text with
 * newlines exactly as the estimator typed it — very often a bulleted list:
 *
 *   Scope Below:
 *   - Install dimmable LED ballast bypass lamps in (212) classroom fixtures
 *   - Install (19) dimming toggle switches
 *
 * That looked right in the textarea and then collapsed into one run-on
 * paragraph everywhere else: HTML collapses newlines inside a `<p>`, and the
 * PDF pushed the whole string through a single wrap-and-draw call. The
 * customer wrote a list and got a wall of text.
 *
 * This is the one place that decides what a line IS. Screen and PDF both walk
 * the same blocks, so they cannot drift apart — never re-parse the text in a
 * renderer.
 *
 * Nothing here changes what is stored: this is purely a rendering concern, so
 * every already-saved quote picks it up with no data migration.
 */

export type TextBlock =
  | { kind: "bullet"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "blank"; text: "" };

/**
 * A line is a bullet when, after trimming, it starts with a bullet marker
 * followed by a space. The marker is stripped from `text` so the renderer
 * draws its own — a PDF has no list element, and on screen the dot has to be
 * separate from the text to hang the wrapped lines under it.
 *
 * `–` (en dash) and `•` are included because pasting from Word or Outlook
 * turns a typed "-" into one of them.
 */
const BULLET = /^([-–—*•])\s+(.*)$/;

export function parseTextBlocks(raw: string | null | undefined): TextBlock[] {
  if (!raw) return [];
  // Normalise Windows/old-Mac line endings so a pasted list behaves the same.
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");

  const blocks: TextBlock[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      // Collapse a run of blank lines into one gap — a pasted list often
      // carries several, and each would otherwise become its own empty row.
      if (blocks.length > 0 && blocks[blocks.length - 1].kind !== "blank") {
        blocks.push({ kind: "blank", text: "" });
      }
      continue;
    }
    const bullet = trimmed.match(BULLET);
    if (bullet) {
      const text = bullet[2].trim();
      // A marker on its own ("-") isn't a bullet, it's a stray character.
      if (text) {
        blocks.push({ kind: "bullet", text });
        continue;
      }
    }
    blocks.push({ kind: "paragraph", text: trimmed });
  }

  // A trailing gap prints as dead space at the bottom of a section.
  while (blocks.length > 0 && blocks[blocks.length - 1].kind === "blank") {
    blocks.pop();
  }

  return blocks;
}

/** True when the text is a plain single paragraph with nothing to lay out. */
export function isPlainParagraph(blocks: TextBlock[]): boolean {
  return blocks.length <= 1 && blocks.every((b) => b.kind === "paragraph");
}

/**
 * A run of consecutive bullets, so the screen can render one real list rather
 * than a series of one-item lists. The PDF walks the blocks directly and
 * doesn't need this.
 */
export type TextGroup =
  | { kind: "bullets"; items: string[] }
  | { kind: "paragraph"; text: string }
  | { kind: "blank" };

/**
 * The same blocks, flattened into one draw instruction per printed line —
 * what the PDF builder needs.
 *
 * The wrapping is handed in (`wrap`) because only the PDF knows how wide a
 * string renders at its current font; the indentation and page-break rules
 * live here so the two downloads can't diverge from each other or from the
 * screen. A bullet's text is wrapped to `width - indent` and drawn at
 * `indent`, so its continuation lines sit under the text rather than under
 * the dot.
 */
export type TextDrawOp =
  | { kind: "gap"; height: number }
  | { kind: "line"; text: string; indent: number; bullet: boolean };

export function layoutTextBlocks(
  raw: string | null | undefined,
  opts: {
    /** Wraps a string to a width, in the caller's own units. */
    wrap: (text: string, width: number) => string[];
    /** Usable column width. */
    width: number;
    /** How far a bullet's text is inset from the margin. */
    indent?: number;
    /** Vertical space a typed blank line becomes. */
    gap?: number;
  },
): TextDrawOp[] {
  const indent = opts.indent ?? 4;
  const gap = opts.gap ?? 2;
  const ops: TextDrawOp[] = [];

  for (const block of parseTextBlocks(raw)) {
    if (block.kind === "blank") {
      ops.push({ kind: "gap", height: gap });
      continue;
    }
    const bullet = block.kind === "bullet";
    const lines = opts.wrap(
      block.text,
      bullet ? opts.width - indent : opts.width,
    );
    lines.forEach((text, i) => {
      ops.push({
        kind: "line",
        text,
        indent: bullet ? indent : 0,
        // Only the first line of a bullet gets a dot.
        bullet: bullet && i === 0,
      });
    });
  }

  return ops;
}

export function groupTextBlocks(blocks: TextBlock[]): TextGroup[] {
  const groups: TextGroup[] = [];
  for (const block of blocks) {
    if (block.kind === "bullet") {
      const last = groups[groups.length - 1];
      if (last && last.kind === "bullets") last.items.push(block.text);
      else groups.push({ kind: "bullets", items: [block.text] });
    } else if (block.kind === "paragraph") {
      groups.push({ kind: "paragraph", text: block.text });
    } else {
      groups.push({ kind: "blank" });
    }
  }
  return groups;
}
