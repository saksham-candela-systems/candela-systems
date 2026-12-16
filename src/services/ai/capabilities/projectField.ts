/**
 * set_project_field — the incentive switch, its amount and programme, the
 * margin target, the internal labor rate, and this project's own energy and
 * incentive rates.
 *
 * These are project-level numbers that used to be reachable only through the
 * intake form, so "turn incentives on for this job" was a trip back through
 * the whole wizard.
 *
 * The whitelist here is the security boundary: `projects` has 42 columns, and
 * exactly eight of them are editable this way.
 *
 * The three rates are the reason `set_incentive_rate` now reads as a last
 * resort. That capability changes `pricing_settings`, i.e. EVERY quote in the
 * workspace; these change one job. "Use $0.11/kWh on this site" is almost
 * always the first, and used to only be expressible as the second.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { toFiniteNumber } from "./lineMatching";

type Op = Extract<PendingOp, { type: "set_project_field" }>;

const FIELDS = [
  "incentivesEnabled",
  "incentiveAmount",
  "incentiveProgramName",
  "marginTargetPct",
  "internalLaborRate",
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  "salesTaxPct",
] as const;

/**
 * Fields where null is a real instruction: "clear this project's override and
 * go back to the workspace default".
 *
 * Everything else on the whitelist has no such state — there is no way to
 * "unset" the incentive switch — so a null there is a malformed op, not a
 * request.
 */
const CLEARABLE: readonly string[] = [
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  /**
   * "Take the sales tax off this quote" is a real instruction and the only
   * way to express it — a rate of 0 and no rate at all mean the same money,
   * but only null leaves the column empty, which is what the form shows as a
   * blank field.
   */
  "salesTaxPct",
];

const FIELD_LABEL: Record<Op["field"], string> = {
  incentivesEnabled: "incentives",
  incentiveAmount: "incentive amount",
  incentiveProgramName: "incentive programme",
  marginTargetPct: "margin target",
  internalLaborRate: "internal labor rate",
  energyRatePerKwh: "energy rate",
  annualOperatingHours: "operating hours",
  incentivePerWatt: "incentive rate",
  salesTaxPct: "sales tax",
};

/** Text, number or switch — each field is written in its own shape. */
const FIELD_KIND: Record<Op["field"], "boolean" | "number" | "text"> = {
  incentivesEnabled: "boolean",
  incentiveAmount: "number",
  incentiveProgramName: "text",
  marginTargetPct: "number",
  internalLaborRate: "number",
  energyRatePerKwh: "number",
  annualOperatingHours: "number",
  incentivePerWatt: "number",
  salesTaxPct: "number",
};

/** Plausible ceilings, so a misread total can't be applied as a rate. */
const FIELD_MAX: Partial<Record<Op["field"], number>> = {
  // $0.12/kWh is typical; $12/kWh is a misread annual bill.
  energyRatePerKwh: 5,
  // 8,760 hours is a full year. More than that is not a number of hours.
  annualOperatingHours: 8760,
  // The same ceiling `set_incentive_rate` uses, for the same reason.
  incentivePerWatt: 25,
  /**
   * A percentage, so 100 is the ceiling by definition — and the same one
   * `normalizeSalesTaxPct` enforces, so a rate Lumen stages is never a rate
   * the engine would then refuse to apply.
   */
  salesTaxPct: 100,
};

export const setProjectField: Capability<Op> = {
  id: "set_project_field",
  stages: ["set_project_field"],
  target: "project",
  /**
   * Both chats. Pricing is the form's whole subject, and since P2 a pricing
   * edit made on the quote lands on the sheet too — so offering it in one
   * place only would make the same change possible from one screen and not
   * the other for no reason anybody could see.
   */
  surfaces: ["sheet", "proposal"],
  fieldWhitelist: FIELDS,
  schema: z.object({
    type: z.literal("set_project_field"),
    field: z.enum(FIELDS),
    label: z.string(),
    oldValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    newValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const field = typeof raw.field === "string" ? raw.field : "";
    if (!(FIELDS as readonly string[]).includes(field)) {
      ctx.warn(
        `I can't change "${field || "that"}" on a project — only ${FIELDS.join(", ")}`,
      );
      return [];
    }
    const typed = field as Op["field"];
    const kind = FIELD_KIND[typed];
    const current = ctx.current ?? {};

    let newValue: string | number | boolean | null = null;
    if (kind === "boolean") {
      // "turn incentives on" arrives as true/false, "true"/"false" or 1/0.
      const v = raw.newValue ?? raw.value;
      if (v === true || v === "true" || v === 1) newValue = true;
      else if (v === false || v === "false" || v === 0) newValue = false;
      else {
        ctx.warn("skipped an incentives change that wasn't on or off");
        return [];
      }
    } else if (kind === "number") {
      /**
       * `?? ` would be wrong here, and was.
       *
       * An explicit `newValue: null` is the whole instruction for a clearable
       * field — it is how "go back to the workspace default" and "this job is
       * tax exempt" are said — but `null ?? undefined` is `undefined`, so the
       * check below never saw the null and every clear was refused as "no
       * usable value". The key's presence is what decides which of the two
       * spellings the model used.
       */
      const supplied = raw.newValue !== undefined ? raw.newValue : raw.value;
      /**
       * An explicit null on a rate means "go back to the workspace default",
       * which is a real instruction and the counterpart of the form's "Use
       * workspace default" button. On every other field it is just a missing
       * value, so it is still refused there.
       */
      const clearing =
        CLEARABLE.includes(typed) &&
        (supplied === null || supplied === "" || supplied === "default");
      if (clearing) {
        newValue = null;
      } else {
        const n = toFiniteNumber(supplied);
        if (n == null || n < 0) {
          ctx.warn(
            `skipped a ${FIELD_LABEL[typed]} change with no usable value`,
          );
          return [];
        }
        const max = FIELD_MAX[typed];
        if (max != null && n > max) {
          ctx.warn(
            `skipped a ${FIELD_LABEL[typed]} of ${n} — that is far outside the plausible range, so I didn't want to guess`,
          );
          return [];
        }
        newValue = n;
      }
    } else {
      const text =
        typeof (raw.newValue ?? raw.value) === "string"
          ? String(raw.newValue ?? raw.value)
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 120)
          : "";
      if (!text) {
        ctx.warn(`skipped a ${FIELD_LABEL[typed]} change with no wording`);
        return [];
      }
      newValue = text;
    }

    const oldValue =
      typed === "incentivesEnabled"
        ? (current.incentivesEnabled ?? null)
        : typed === "incentiveAmount"
          ? (current.incentiveAmount ?? null)
          : typed === "incentiveProgramName"
            ? (current.incentiveProgramName ?? null)
            : typed === "marginTargetPct"
              ? (current.marginTargetPct ?? null)
              : typed === "internalLaborRate"
                ? (current.internalLaborRate ?? null)
                : typed === "salesTaxPct"
                  ? (current.salesTaxPct ?? null)
                  : // The three rates: `current` carries the workspace value,
                    // not the project's own, so there is nothing honest to
                    // report as the previous value. Left null rather than
                    // claiming the default was this project's setting.
                    null;

    return [
      {
        type: "set_project_field",
        field: typed,
        label: FIELD_LABEL[typed],
        oldValue,
        newValue,
      },
    ];
  },

  summarize: (op) => {
    if (op.field === "incentivesEnabled") {
      return `Turn incentives ${op.newValue ? "on" : "off"} for this project`;
    }
    if (CLEARABLE.includes(op.field) && op.newValue == null) {
      return `Use the workspace default ${op.label} for this project again`;
    }
    if (op.field === "energyRatePerKwh") {
      return `Set this project's energy rate to $${op.newValue}/kWh (this project only, not the workspace)`;
    }
    if (op.field === "annualOperatingHours") {
      return `Set this project's operating hours to ${op.newValue} h/yr (this project only)`;
    }
    if (op.field === "incentivePerWatt") {
      return `Set this project's incentive rate to $${op.newValue}/W reduced (this project only, not the workspace)`;
    }
    if (op.field === "salesTaxPct") {
      return `Set this project's sales tax to ${op.newValue}% (charged on the investment after incentives)`;
    }
    const shown =
      op.field === "marginTargetPct"
        ? `${op.newValue}%`
        : typeof op.newValue === "number"
          ? `$${op.newValue}`
          : String(op.newValue);
    return `Set the project's ${op.label} to ${shown}${
      op.oldValue != null && op.oldValue !== "" ? ` (was ${op.oldValue})` : ""
    }`;
  },

  apply: async (op, ctx) => {
    /**
     * Four of these five fields live on the costing sheet as well as on the
     * `projects` row, so they go through a sheet operation — writing the
     * column directly is exactly how a Lumen change used to be reverted by
     * the next form save. The sheet write derives the project columns from
     * the sheet afterwards, so both stay in step.
     *
     * `marginTargetPct` is the exception: it is a reporting target with no
     * representation on the sheet and no effect on the projection, so it is
     * still a direct write. Making it a sheet field would mean widening the
     * form payload for a value the form does not collect.
     */
    if (op.field === "marginTargetPct") {
      const { projects } = await import("@/server/db/schema");
      const { eq } = await import("drizzle-orm");
      // A `numeric` column, which Drizzle writes as a string, stored as a
      // decimal (22% → "0.22") exactly as the quote page stores it.
      // biome-ignore lint/suspicious/noExplicitAny: drizzle handle is untyped here
      await (ctx.db as any)
        .update(projects)
        .set({
          marginTargetPct: String(Number(op.newValue) / 100),
          updatedAt: new Date(),
        })
        .where(eq(projects.id, ctx.projectId));
    } else {
      ctx.emitSheetOp({
        type: "set_sheet_field",
        field: op.field,
        value:
          op.field === "incentivesEnabled"
            ? op.newValue === true
            : op.field === "incentiveProgramName"
              ? String(op.newValue)
              : // null passes straight through for a clearable rate: the
                // sheet model reads it as "back to the workspace default".
                op.newValue == null
                ? null
                : Number(op.newValue),
      });
    }

    ctx.audit({
      opType: "set_project_field",
      targetId: ctx.projectId,
      field: op.field,
      oldValue: op.oldValue != null ? String(op.oldValue) : null,
      newValue: String(op.newValue),
      description: `Project: set ${op.label} to ${op.newValue}`,
    });
  },

  promptDoc: `Change a project-level number — the incentive switch, its amount or programme, the margin target, the internal labor rate, or THIS PROJECT'S OWN energy and incentive rates:
{"type":"set_project_field","field":"incentivesEnabled"|"incentiveAmount"|"incentiveProgramName"|"marginTargetPct"|"internalLaborRate"|"energyRatePerKwh"|"annualOperatingHours"|"incentivePerWatt"|"salesTaxPct","newValue":<number|string|boolean|null>}
- marginTargetPct is a percentage as typed (22 means 22%).
- energyRatePerKwh ($/kWh), annualOperatingHours (h/yr) and incentivePerWatt
  ($/W reduced) apply to THIS PROJECT ONLY. Use these whenever the user gives
  a rate for this job, this site or this customer — "we're going with 11 cents
  here", "they run two shifts", "their utility pays $1.00 a watt".
- Send newValue: null on one of those three to clear this project's rate and
  go back to the workspace default.
- A rate given for one job, one site or one customer is ALWAYS one of these
  three fields. Never reach for a workspace-wide default to satisfy it: that
  would change every other quote too.
- salesTaxPct is THIS JOB'S sales tax, as a PERCENTAGE as typed: 18 means
  18%, 10.5 means 10.5%. Never send 0.18. It is the field for "change the
  sales tax to 18%", "add 8.25% tax", "this one's tax exempt" (send null).
  There is no other sales-tax field and no automatic rate lookup — use the
  rate the user gives you.
- Nothing else on the project can be changed this way.`,
};
