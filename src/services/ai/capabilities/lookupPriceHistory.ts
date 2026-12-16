/**
 * price_history — what this company has charged for a fixture before.
 *
 * The first lookup, and the one Shashi asked for: "give me like this light,
 * two by four, T8 non-dimming — what was the last price?"
 *
 * Read-only by construction (see `lookupTypes`). The rules in `promptDoc` are
 * the important part: an answer built from general knowledge about what LED
 * retrofits "usually" cost would be worse than no answer at all, because it
 * would look exactly like a real one.
 */

import { z } from "zod";
import type { Lookup, LookupResult } from "./lookupTypes";

const argsSchema = z.object({
  /** What to search for — the fixture as a person would describe it. */
  description: z.string().min(2).max(120),
  /** How many lines to quote back. Kept small: this goes into a prompt. */
  limit: z.number().int().min(1).max(25).optional(),
});

type Args = z.infer<typeof argsSchema>;

export const priceHistoryLookup: Lookup<Args> = {
  id: "price_history",
  schema: argsSchema,

  run: async (args, ctx): Promise<LookupResult> => {
    const { queryPriceHistory } = await import(
      "@/services/db/priceHistoryService"
    );
    const answer = await queryPriceHistory(args.description, {
      limit: args.limit ?? 12,
      // The open quote is not "history" — quoting it back as precedent would
      // be circular, and the estimator can already see it.
      excludeQuoteId: ctx.quoteId,
    });

    if (answer.stats.lineCount === 0) {
      return {
        found: false,
        note: `No line in this workspace's history matches "${args.description}". Say so plainly — do not estimate a price.`,
      };
    }

    return {
      found: true,
      note: `${answer.stats.lineCount} past line(s) across ${answer.stats.projectCount} project(s). Every figure below is a real row from this workspace — cite the project and date.`,
      data: answer,
    };
  },

  promptDoc: `Look up what this company has actually charged for a fixture before:
{"type":"lookup","lookup":"price_history","args":{"description":"2x4 T8 non-dimming","limit":12}}

Use it whenever the question is about a past price, a typical price, what
"we" charge, or whether a number on this quote is in line with previous jobs.

Rules, without exception:
- EVERY figure in your answer must come from a row the lookup returned. Never
  estimate a price from general knowledge about lighting — a made-up number is
  indistinguishable from a real one to the person reading it, and they will
  send it to a customer.
- CITE what you found: the project name and the date, not a bare number. A
  figure the estimator cannot trace is a figure they will not use. e.g.
  "$48.00 on ASA Rogers Park, 4 Sep; $52.00 on Elston Depot, 12 Aug".
- If it returns found:false, say plainly that there is no history for that and
  stop. Do not offer a guess, a range from memory, or a "typical" figure.
- Asking for a lookup is not an answer. After the result comes back, reply
  with {"type":"answer","text":...} as usual.`,
};
