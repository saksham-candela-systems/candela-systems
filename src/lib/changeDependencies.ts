/**
 * src/lib/changeDependencies.ts
 *
 * Which staged changes can be decided on their own, and which cannot.
 *
 * Both chats stage a list of changes and let the estimator accept or discard
 * each one. Some of them are not independent: two edits to the same cell, a
 * row added and then priced, a proposal row added and then removed. Taking
 * the second without the first records a before-value that never existed;
 * discarding the first without the second leaves the second resting on
 * nothing.
 *
 * The rule is the same on both surfaces, so it lives here rather than twice:
 * order the changes as they were proposed, give each one a key naming WHAT it
 * writes to, and say that any two changes whose keys describe the same thing
 * are tied together — earlier to later.
 *
 * Pure and shapeless on purpose. It knows nothing about ops, quotes or
 * sheets; the two callers translate their own operations into keys.
 */

/** What a change writes to, as a comparable string. */
export type TargetKey = string;

export type DependencyLinks = {
  /** Indexes of earlier changes this one must follow. */
  requires: number[];
  /** Indexes of later changes that rely on this one still being here. */
  requiredBy: number[];
};

/**
 * True when two keys are about the same thing.
 *
 * Not just equality: a key may NEST. "Remove row 7" is `row:7` and "change
 * row 7's quantity" is `row:7:qty`, and those are plainly one subject even
 * though the strings differ — so a key that is a `:`-separated prefix of
 * another conflicts with it. The separator is required, or `row:7` would
 * also claim `row:70`.
 */
export function targetsConflict(a: TargetKey, b: TargetKey): boolean {
  if (a === b) return true;
  return a.startsWith(`${b}:`) || b.startsWith(`${a}:`);
}

/**
 * The links between a list of changes, by position.
 *
 * Positional because the caller already has the changes in order and knows
 * its own ids; returning indexes keeps this free of any opinion about what a
 * change's name looks like.
 */
export function dependenciesByTarget(keys: TargetKey[]): DependencyLinks[] {
  const links: DependencyLinks[] = keys.map(() => ({
    requires: [],
    requiredBy: [],
  }));
  for (let later = 1; later < keys.length; later++) {
    for (let earlier = 0; earlier < later; earlier++) {
      if (!targetsConflict(keys[later], keys[earlier])) continue;
      links[later].requires.push(earlier);
      links[earlier].requiredBy.push(later);
    }
  }
  return links;
}

/**
 * Why an individual action is unavailable, in words the estimator can act on,
 * or null when it is available.
 *
 * One sentence, built here, so the tooltip on a disabled button and the
 * refusal the server sends back are the same sentence rather than two that
 * drift apart.
 */
export function describeBlockedAction(
  action: "accept" | "discard",
  blockingDescriptions: string[],
): string | null {
  if (blockingDescriptions.length === 0) return null;
  const names = blockingDescriptions.map((d) => `"${d}"`).join(", ");
  const one = blockingDescriptions.length === 1;
  return action === "accept"
    ? `This change builds on ${names}, which is still pending. Accept ${
        one ? "that one" : "those"
      } first, or use Accept all.`
    : `${names} ${one ? "builds" : "build"} on this change. Discard ${
        one ? "that one" : "those"
      } first, or use Discard all.`;
}
