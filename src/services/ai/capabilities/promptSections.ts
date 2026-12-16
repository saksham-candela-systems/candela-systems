/**
 * src/services/ai/capabilities/promptSections.ts
 *
 * Removing hand-written capability lists from a loaded system prompt.
 *
 * The base prompt is editable (Prompt Configs) and this workspace's SAVED
 * override still describes exactly three ops — it predates the proposal-summary
 * capabilities entirely. That override is the drift, pinned in the database:
 * whatever the code supports, the model was being told less.
 *
 * So the op schemas are generated from the registry and appended, and any
 * hand-written section that used to declare them is stripped out of the base
 * first. Everything else in an override — tone, analysis rules, house style —
 * is left exactly as written, because that is what it is for.
 */

/** Headings whose sections declared op JSON by hand. */
const LEGACY_HEADINGS = ["## Op object schemas", "## Proposal-summary ops"];

/**
 * Drops the legacy sections from a prompt, keeping everything else.
 *
 * A section runs from its heading to the next line starting with "## ", so an
 * override that reworded a heading keeps its own text and only the recognised
 * blocks are removed.
 */
export function stripLegacyCapabilitySections(prompt: string): string {
  let result = prompt;
  for (const heading of LEGACY_HEADINGS) {
    for (;;) {
      const start = result.indexOf(heading);
      if (start === -1) break;
      const rest = result.slice(start + heading.length);
      const nextHeading = rest.search(/\n## /);
      const end =
        nextHeading === -1
          ? result.length
          : start + heading.length + nextHeading + 1;
      result = `${result.slice(0, start)}${result.slice(end)}`;
    }
  }
  // Collapse the blank lines the removal leaves behind.
  return result.replace(/\n{3,}/g, "\n\n").trim();
}

/** True when a prompt still contains a hand-written op list. */
export function hasLegacyCapabilitySections(prompt: string): boolean {
  return LEGACY_HEADINGS.some((heading) => prompt.includes(heading));
}
