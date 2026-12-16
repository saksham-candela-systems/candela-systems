/**
 * set_incentive_rate — the WORKSPACE DEFAULT $/watt-reduced incentive rate.
 *
 * Since projects gained their own `incentive_per_watt`, this is the rarer of
 * the two and the more dangerous: `set_project_field` changes one job, this
 * changes the default for every job that has no rate of its own. The prompt
 * now points the model at the project field first, and everything here still
 * says "workspace-wide" in every description, because an estimator approving
 * it on one quote is changing the incentive on all of them.
 *
 * Todd's example: "there is a $0.80 per watt reduced incentive — can you run
 * that starting wattage as this, ending wattage as this, and show that on
 * there?"
 *
 * The rate lives in `pricing_settings`, which is WORKSPACE-WIDE. That is the
 * whole reason this is its own capability rather than a project field: every
 * description of it has to say so, because the estimator approving it on one
 * quote is changing the incentive on every quote. A change that reads like a
 * local edit but isn't is the kind of thing that gets noticed a month later on
 * somebody else's job.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { toFiniteNumber } from "./lineMatching";

type Op = Extract<PendingOp, { type: "set_incentive_rate" }>;

/** Above this, it is almost certainly a total rather than a per-watt rate. */
const MAX_RATE = 25;

export const setIncentiveRate: Capability<Op> = {
  id: "set_incentive_rate",
  stages: ["set_incentive_rate"],
  target: "settings",
  /**
   * The quote's chat only, and even there it is the last resort. This is a
   * WORKSPACE default: offering it on the form — whose entire subject is one
   * job — would invite exactly the mistake the project-level rate exists to
   * prevent.
   */
  surfaces: ["proposal"],
  fieldWhitelist: ["incentivePerWatt"],
  schema: z.object({
    type: z.literal("set_incentive_rate"),
    oldRate: z.number().nullable(),
    newRate: z.number().positive().max(MAX_RATE),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const rate = toFiniteNumber(raw.newRate ?? raw.rate ?? raw.value);
    if (rate == null || rate <= 0) {
      ctx.warn("skipped an incentive-rate change with no usable rate");
      return [];
    }
    if (rate > MAX_RATE) {
      // $0.80/W is typical; $800/W is a misread total, and applying it would
      // wipe out the price of the job.
      ctx.warn(
        `skipped an incentive rate of $${rate}/W — that is far outside the plausible range, so I didn't want to guess`,
      );
      return [];
    }
    return [
      {
        type: "set_incentive_rate",
        oldRate: ctx.current?.incentivePerWatt ?? null,
        newRate: Math.round(rate * 10000) / 10000,
      },
    ];
  },

  summarize: (op) =>
    `Set the incentive rate to $${op.newRate}/watt reduced${
      op.oldRate != null ? ` (was $${op.oldRate})` : ""
    } — workspace-wide, so this affects every quote, not just this one`,

  apply: async (op, ctx) => {
    const { pricingSettings } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    // biome-ignore lint/suspicious/noExplicitAny: drizzle handle is untyped here
    const db = ctx.db as any;
    const [existing] = await db
      .select({ id: pricingSettings.id })
      .from(pricingSettings)
      .limit(1);
    if (existing) {
      await db
        .update(pricingSettings)
        .set({ incentivePerWatt: String(op.newRate), updatedAt: new Date() })
        .where(eq(pricingSettings.id, existing.id));
    } else {
      await db
        .insert(pricingSettings)
        .values({ incentivePerWatt: String(op.newRate) });
    }
    ctx.audit({
      opType: "set_incentive_rate",
      targetId: null,
      field: "incentivePerWatt",
      oldValue: op.oldRate != null ? String(op.oldRate) : null,
      newValue: String(op.newRate),
      description: `Workspace setting: incentive rate set to $${op.newRate}/watt reduced (affects every quote)`,
    });
  },

  promptDoc: `Change the WORKSPACE DEFAULT $/watt-reduced incentive rate:
{"type":"set_incentive_rate","newRate":0.80}
- This changes the default for EVERY PROJECT in the workspace, including
  quotes already written and quotes somebody else is working on right now.
  It is almost never what someone asking about one job wants.
- For a rate that applies to THIS project only — "this site's utility pays
  $1.00 a watt", "we're using 11 cents here" — use set_project_field with
  field "incentivePerWatt" instead. That is the right answer unless the user
  explicitly says they want to change the default for every project.
- When you do propose this, say in your summary that it affects every quote.`,
};
