/**
 * src/services/ai/capabilities/lookupTypes.ts
 *
 * The second kind of registry entry: something Lumen can LOOK UP.
 *
 * Shashi's first stated use case: "give me like this light, two by four, T8
 * non-dimming — what was the last price?" Lumen could reason about the open
 * quote and nothing else, while every historical line the company has ever
 * quoted sat in the database.
 *
 * A lookup is deliberately NOT a capability. It is a separate type in a
 * separate registry with a separate accessor, and — this is the point — it
 * has no member that could write:
 *
 *   Capability: { schema, fieldWhitelist, repair, summarize, apply, stages }
 *   Lookup:     { schema, run }
 *
 * There is no `apply` to call, no `stages` to put in a batch and no
 * `fieldWhitelist` to widen, so a future lookup cannot be turned into an edit
 * by someone adding a field to it — they would have to write a whole
 * capability, which is a deliberate act and goes through the approval flow
 * like every other change. The op validator has never heard of a lookup id, so
 * a lookup can never produce a pending change even if the model asks for one.
 */

import type { z } from "zod";

/**
 * Every lookup id, as data.
 *
 * Here rather than derived from the registry because the registry is
 * SERVER-ONLY: a lookup reads the database, so the module that holds it can
 * never be reachable from the browser bundle. The op validator is
 * client-reachable and still needs to recognise a lookup id to say "that's
 * something I look up, not something I change" — so the ids live in this
 * import-free module, and `lookups.ts` asserts at load that its registry
 * matches this list exactly. One list, checked in two directions.
 */
export const LOOKUP_IDS = ["price_history"] as const;

export type LookupId = (typeof LOOKUP_IDS)[number];

/** What a lookup may read. It gets the quote's identity and nothing else. */
export type LookupContext = {
  projectId: number;
  quoteId: number;
};

/**
 * The shape every lookup returns.
 *
 * `found` rather than an empty array with no explanation: "we have never
 * quoted that" is an ANSWER, and the model has to be able to say it plainly
 * instead of reaching for general knowledge. `note` is what it should say.
 */
export type LookupResult<T = unknown> = {
  found: boolean;
  /** One plain sentence about what was or wasn't found. */
  note: string;
  data?: T;
};

export type Lookup<TArgs = Record<string, unknown>> = {
  id: LookupId;
  /** Argument shape. Anything that fails this is refused, not guessed at. */
  schema: z.ZodType<TArgs>;
  /** Read-only. Nothing in this signature can write. */
  run: (args: TArgs, ctx: LookupContext) => Promise<LookupResult>;
  /** What the model is told: the JSON to ask with, and the rules for using it. */
  promptDoc: string;
};
