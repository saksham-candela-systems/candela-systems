/**
 * src/services/ai/capabilities/lookups.ts
 *
 * The lookup registry — SERVER ONLY.
 *
 * A lookup reads the database, so this module (unlike the write-capability
 * registry, whose `summarize` the browser uses for the review banner) must
 * never end up in the client bundle: `@/lib/db` is marked server-only and the
 * bundler refuses it, correctly, even inside a lazily-imported chunk. Keeping
 * lookups here is what keeps that line clean, and it happens to make the
 * separation the design wanted physical: the client can describe a change, and
 * cannot reach a read.
 */

import {
  LOOKUP_IDS,
  type Lookup,
  type LookupContext,
  type LookupResult,
} from "./lookupTypes";
import { priceHistoryLookup } from "./lookupPriceHistory";

export const LOOKUPS: Lookup[] = [priceHistoryLookup as unknown as Lookup];

/**
 * The ids in `lookupTypes` are what the client-reachable validator checks
 * against. If the two ever disagree, the validator would mis-describe a real
 * lookup — so they are compared here, at load, as well as in a test.
 */
const registryIds = LOOKUPS.map((l) => l.id).sort();
const declaredIds = [...LOOKUP_IDS].sort();
if (registryIds.join(",") !== declaredIds.join(",")) {
  throw new Error(
    `Lookup registry and LOOKUP_IDS disagree: [${registryIds}] vs [${declaredIds}]`,
  );
}

const BY_ID = new Map(LOOKUPS.map((l) => [l.id, l]));

export function getLookup(id: unknown): Lookup | undefined {
  return typeof id === "string"
    ? BY_ID.get(id as (typeof LOOKUP_IDS)[number])
    : undefined;
}

export function lookupIds(): string[] {
  return LOOKUPS.map((l) => l.id);
}

/**
 * Runs a lookup the model asked for.
 *
 * Never throws: a failed lookup comes back as `found: false` with a reason, so
 * the model answers "I couldn't check that" rather than the request dying and
 * the user seeing an error.
 */
export async function runLookup(
  id: unknown,
  rawArgs: unknown,
  ctx: LookupContext,
): Promise<LookupResult> {
  const lookup = getLookup(id);
  if (!lookup) {
    return {
      found: false,
      note: `There is no "${String(id)}" lookup. Answer from the quote context instead, and don't invent figures.`,
    };
  }
  const parsed = lookup.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      found: false,
      note: `That lookup needs different arguments (${
        parsed.error.issues[0]?.message ?? "invalid arguments"
      }). Ask again with a plain description.`,
    };
  }
  try {
    return await lookup.run(parsed.data, ctx);
  } catch (err) {
    console.error(`[lookup:${lookup.id}]`, err);
    return {
      found: false,
      note: "That lookup failed to run, so there is no history to quote. Say so rather than estimating.",
    };
  }
}

/**
 * What the model is told about reads, generated from the registry for the
 * same reason the write list is (see `index.ts`).
 */
export function lookupPromptDoc(): string {
  if (LOOKUPS.length === 0) return "";
  return `## What I can look up (${LOOKUPS.length})

A lookup READS this workspace's own data. It changes nothing, and it can never
edit a quote. Ask for one by replying with the envelope below INSTEAD of an
answer; the result comes straight back to you, and you then answer as usual.

${LOOKUPS.map((l) => l.promptDoc).join("\n\n")}`;
}
