/**
 * src/server/quickQuoteExtractCore.ts
 *
 * Server-only Quick Quote extraction: the single implementation behind the
 * browser-facing `extractQuickQuote` server function and the internal server
 * callers (Lumen draft creation, fixture-table preview). Uses the same
 * server-side Anthropic setup as the rest of Lumen (`AIS_ANTHROPIC_API_KEY`).
 * The model's JSON is validated against `aiExtractionSchema`, then grounded
 * in the user's own words — nothing the request does not say survives.
 *
 * Read-only: writes nothing. Saving is `quickQuoteService`.
 */

import {
  type DisclosedDefault,
  QQ_AI_LIMITS,
  type QuickQuoteIntake,
} from "@/lib/quickQuote";
import type { ExtractionFailureKind } from "@/lib/quickQuoteExtraction";
import {
  type ExtractInput,
  normalizeExtractInput,
} from "@/lib/quickQuoteExtractInput";

export type { ExtractInput };

export type ExtractResult = {
  intake: QuickQuoteIntake;
  defaults: DisclosedDefault[];
  aiConfigured: boolean;
  error: string | null;
  /** Why the reading failed, when it did. The draft is never changed then. */
  failure?: ExtractionFailureKind | null;
};

export const QUICK_QUOTE_SYSTEM_PROMPT = `You extract job requirements for a commercial lighting quote from the user's own words.

Return ONLY one JSON object, no prose, with exactly these keys:
{
  "customer": string|null,
  "projectName": string|null,
  "location": string|null,
  "scope": "turnkey"|"labor_only"|null,
  "project": { "siteName", "address", "buildingUnit", "city", "state", "postalCode", "country",
               "contactPerson", "contactEmail", "buildingType", "utilityCompany", "scopeSummary",
               "estimatorName", "estimatorEmail": string|null },
  "lines": [{ "ref": string|null, "existingFixture": string|null, "product": string|null, "quantity": integer|null,
              "material":  { "amount": number|null, "unit": "per_fixture"|"per_hour"|"total"|"unknown"|null },
              "labor":     { "amount": number|null, "unit": "per_fixture"|"per_hour"|"total"|"unknown"|null },
              "laborHours": { "value": number|null, "basis": "per_fixture"|"total"|null, "unit": "hours"|"minutes"|null },
              "misc":      { "amount": number|null, "unit": "per_fixture"|"total"|"unknown"|null } | null,
              "recycling": { "amount": number|null, "unit": "per_fixture"|"total"|"unknown"|null } | null,
              "incentive": { "amount": number|null, "unit": "per_fixture"|"total"|"unknown"|null } | null,
              "wattsBefore": number|null, "wattsAfter": number|null, "markupPct": number|null,
              "notes": string|null, "clear": string[] }],
  "additionalCosts": [{ "description": string|null, "amount": number|null,
              "basis": "per_fixture"|"lump_sum"|"unknown"|null,
              "appliesTo": "all"|integer[]|null }],
  "pricing": { "markupPct", "salesTaxPct", "internalLaborRate", "incentiveAmount", "incentivePerWatt",
               "energyRatePerKwh", "annualOperatingHours": number|null,
               "incentivesEnabled": boolean|null, "incentiveProgramName": string|null } | null,
  "budgets": { "equipment"|"dumpster"|"sample"|"misc": { "amount": number|null, "notes": string|null } } | null,
  "proposalFormat": "one_page"|"standard"|null,
  "notes": string[],
  "clear": string[],
  "requirements": string[],
  "exclusions": string[],
  "questions": [{ "field": string, "question": string }]
}

Limits (a reply over any limit is rejected): at most ${QQ_AI_LIMITS.lines} lines, ${QQ_AI_LIMITS.additionalCosts} additionalCosts, ${QQ_AI_LIMITS.questions} questions, ${QQ_AI_LIMITS.requirements} requirements, ${QQ_AI_LIMITS.exclusions} exclusions, ${QQ_AI_LIMITS.notes} notes, ${QQ_AI_LIMITS.clear} top-level "clear" entries and ${QQ_AI_LIMITS.lineClear} per line. Use no keys other than those above.

Rules:
- Use ONLY what the user wrote. Never invent or estimate customers, addresses, products, quantities, prices, wattages, incentives or specifications. Unknown = null (never 0). An explicit 0 the user states stays 0.
- Copy names exactly as written (e.g. "Product X").
- location: the location exactly as written. project: its parts — "Harold Washington Library in Chicago" → siteName "Harold Washington Library", city "Chicago". Never copy the whole location into both address and city; address only for a street address the user gave; never invent a ZIP.
- project.scopeSummary: a short scope only when the user states one (e.g. "retrofit 100 fixtures to LED"); it is separate from "scope" (turnkey/labor_only).
- project.contactPerson/contactEmail are the CUSTOMER's contact; estimatorName/estimatorEmail only when the user names the estimator.
- Each distinct fixture scope is its own line. Never merge lines, even when two rows share a quantity or price. A retrofit "from fluorescent to LED lamps and drivers" is ONE line: existingFixture "fluorescent", product "LED lamps and drivers".
- "existingFixture" is what is there now; "product" is the replacement/retrofit. Keep each pair together on its own line. If only one product is named with no existing fixture, put it in "product" and leave "existingFixture" null.
- Tables: each data row is one line. A unit stated in a column header (e.g. "Material cost per fixture") applies to every amount in that column.
- If a table was pasted with its separators missing (cells run together, e.g. "Retrofit10$120$452x2 Panel"), read each row in order using the header's column order and the row numbers; copy every amount exactly as written for that row. Never adjust an amount to match any total.
- Expected totals, summaries, validation checklists and instructions to check or review are NOT lines; never add a line for them.
- Amounts are plain numbers in dollars (no "$"). Percentages are plain numbers (15 for 15%).
- Units: "per_fixture" only when the text says per fixture/each/ea/per unit; "per_hour" for /hr, per hour, hourly; "total" for total/lump sum/flat or a line total. Otherwise "unknown". $45 per fixture, $45/hour and $45 total are different. Never multiply a total by quantity.
- Fixture-related charges stay on their line: miscellaneous materials per fixture → line "misc"; recycling/disposal per fixture → line "recycling"; incentive/rebate per fixture → line "incentive". A COMBINED charge like "misc. materials/recycling $5 per fixture" is ONE charge: put it ONLY in "misc" (recycling null). Separately stated misc and recycling amounts go in their own fields.
- budgets: flat project charges for equipment/lift rental, a dumpster, samples, or project miscellaneous.
- additionalCosts: other genuine project-level charges (permits, freight, …), or a per-fixture charge whose fixture lines are unclear. NEVER put any charge in "lines" as a product. Never put the same charge in a line field, a budget AND additionalCosts. basis "per_fixture" when the text says per fixture/each; "lump_sum" for total/lump sum/flat; otherwise "unknown". appliesTo: "all" only if the text says all/every fixture; line indexes only if the text names those lines; otherwise null.
- "Material cost per fixture is $30" and "$30 per fixture" both mean material $30 per_fixture. Never infer a unit for an amount that states none (e.g. "labor is $50" → "unknown").
- laborHours: only when the user states labor time ("2 hours per fixture" → value 2, per_fixture, hours; "45 minutes each" → 45, per_fixture, minutes). Never estimate time, and never invent hours when labor is given in dollars.
- wattsBefore/wattsAfter: watts per fixture, only when stated. markupPct on a line only when a markup is stated for that line; pricing.markupPct is the overall material markup.
- projectName: only when the user names the project (e.g. "project name is …"). A building, site or customer is NOT a project name — leave it null.
- scope: "turnkey" only if the user supplies material or says turnkey / supply and install; "labor_only" only if they say labor only / install only / customer-supplied material. Otherwise null.
- proposalFormat: "one_page" when a one-page proposal is requested; "standard" only when the user asks to drop that.
- requirements/exclusions/notes: other explicit conditions and notes, in the user's words.
- questions: at most ${QQ_AI_LIMITS.questions}, short and focused, only for genuinely ambiguous or contradictory inputs that affect the price. Never ask about details the user simply didn't mention (address, ZIP, contacts, product specs, schedules, terms, rebates) — leave those null. An empty list is normal. Field names: "customer", "projectName", "location", "scope", "project.<key>", "pricing.<key>", "lines.<index>.<field>" (material, labor, misc, recycling, incentive, quantity, product, laborHours).
- If a "Current extraction" is given, the user is clarifying or correcting it: return the full updated extraction. Keep every line's "ref" exactly as given so corrections update that line; rename a product on its existing line; add a new line only when the user asks for another fixture scope. Keep every value that was not corrected; the latest correction wins for the field it mentions. To deliberately remove a value, list its field in "clear" (line-level: "misc", "recycling", "incentive", "wattsBefore", "wattsAfter", "markupPct", "notes", "laborHours"; top-level: "project.<key>", "pricing.<key>", "budgets.<key>", "proposalFormat").`;

function aiKey(): string | null {
  if (typeof process === "undefined") return null;
  return process.env.AIS_ANTHROPIC_API_KEY ?? null;
}

/**
 * Validates and normalizes the input, checks the viewer, then extracts.
 * Validation and authentication run here so no caller can bypass them.
 */
export async function extractQuickQuoteCore(
  input: ExtractInput,
): Promise<ExtractResult> {
  const data = normalizeExtractInput(input);
  const { requireViewer } = await import("@/server/viewer");
  await requireViewer("use Quick Quote");
  const { aiExtractionSchema, mergeIntake, emptyIntake } = await import(
    "@/lib/quickQuote"
  );

  const defaults = await loadDisclosedDefaults();
  const base = data.current ?? emptyIntake();
  const apiKey = aiKey();
  if (!apiKey) {
    return {
      intake: base,
      defaults,
      aiConfigured: false,
      error:
        "AI extraction isn't configured for this workspace. You can still fill in the review by hand and save the draft.",
    };
  }

  const { createAnthropicClient } = await import("@/server/httpLog");
  const { extractJsonObjects } = await import("@/services/ai/lumenProposer");
  const client = await createAnthropicClient(apiKey, {
    module: "quick-quote-extract",
  });

  // Validation notes ("Expected …", checklists) are the user's own check
  // figures: never sent to extraction, never used to ground a price.
  const { splitValidationNotes, readExtraction } = await import(
    "@/lib/quickQuoteInstructions"
  );
  const { inputs } = splitValidationNotes(data.request);
  const userContent = [
    data.context.length
      ? `Earlier statements by the user in chat (lower priority — the request and clarifications win if they differ):\n${data.context.map((c) => `- ${c}`).join("\n")}`
      : "",
    `Original request:\n${inputs}`,
    data.clarifications.length
      ? `Clarifications / corrections (latest last):\n${data.clarifications.map((c, i) => `${i + 1}. ${c}`).join("\n")}`
      : "",
    data.current
      ? `Current extraction:\n${JSON.stringify(toAiShape(data.current))}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const { runExtraction, expectedLineCount } = await import(
    "@/lib/quickQuoteExtraction"
  );
  const run = await runExtraction({
    schema: aiExtractionSchema,
    extractObjects: extractJsonObjects,
    userContent,
    expectedLines: expectedLineCount(inputs, data.current?.lines.length ?? 0),
    call: async (messages, maxTokens) => {
      const res = await client.messages.create({
        model: "claude-haiku-4-5",
        max_tokens: maxTokens,
        temperature: 0,
        system: QUICK_QUOTE_SYSTEM_PROMPT,
        messages,
      });
      return {
        text: res.content
          .map((b) => (b.type === "text" ? b.text : ""))
          .join(""),
        stopReason: res.stop_reason ?? null,
        usage: res.usage,
      };
    },
    // Safe diagnostics only: stop reason, token usage, issue paths and
    // messages. Never the request, the reply or credentials.
    log: (d) => {
      if (d.outcome !== "ok")
        console.warn("[quickQuoteExtract]", JSON.stringify(d));
    },
  });

  if (!run.ok) {
    // The draft is returned untouched: request and manual edits are kept.
    return {
      intake: base,
      defaults,
      aiConfigured: true,
      error: run.message,
      failure: run.kind,
    };
  }
  const fresh = readExtraction({
    request: data.request,
    clarifications: data.clarifications,
    context: data.context,
    ai: run.data,
  });
  return {
    intake: data.current
      ? mergeIntake(
          data.current,
          fresh,
          data.clarifications[data.clarifications.length - 1] ?? "",
        )
      : fresh,
    defaults,
    aiConfigured: true,
    error: null,
    failure: null,
  };
}

export function toAiShape(i: QuickQuoteIntake) {
  const cost = (
    c: { amount: number | null; unit: string | null } | undefined,
  ) => (c ? { amount: c.amount, unit: c.unit } : null);
  const project = Object.fromEntries(
    Object.entries(i.project ?? {})
      .filter(([, f]) => f?.value)
      .map(([k, f]) => [k, f?.value ?? null]),
  );
  const rates = i.pricing?.rates ?? {};
  return {
    customer: i.customer.value,
    projectName: i.projectName.value,
    location: i.location.value,
    scope: i.scope.value,
    project,
    lines: i.lines.map((l) => ({
      ref: l.id,
      existingFixture: l.existingFixture ?? null,
      product: l.product,
      quantity: l.quantity,
      material: { amount: l.material.amount, unit: l.material.unit },
      labor: { amount: l.labor.amount, unit: l.labor.unit },
      laborHours: l.laborHours ?? null,
      misc: cost(l.misc),
      recycling: cost(l.recycling),
      incentive: cost(l.incentive),
      wattsBefore: l.wattsBefore?.value ?? null,
      wattsAfter: l.wattsAfter?.value ?? null,
      markupPct: l.markupPct?.value ?? null,
      notes: l.notes ?? null,
    })),
    additionalCosts: (i.additionalCosts ?? []).map((c) => ({
      description: c.description,
      amount: c.amount,
      basis: c.basis,
      appliesTo:
        c.appliesTo === "all"
          ? "all"
          : Array.isArray(c.appliesTo)
            ? c.appliesTo
                .map((id) => i.lines.findIndex((l) => l.id === id))
                .filter((n) => n >= 0)
            : null,
    })),
    pricing: {
      markupPct:
        i.pricing?.markupSource === "user" ? i.pricing.markupPct : null,
      salesTaxPct:
        i.pricing?.taxSource === "user" ? i.pricing.salesTaxPct : null,
      internalLaborRate: rates.internalLaborRate?.value ?? null,
      incentiveAmount: rates.incentiveAmount?.value ?? null,
      incentivePerWatt: rates.incentivePerWatt?.value ?? null,
      energyRatePerKwh: rates.energyRatePerKwh?.value ?? null,
      annualOperatingHours: rates.annualOperatingHours?.value ?? null,
      incentivesEnabled: i.pricing?.incentivesEnabled ?? null,
      incentiveProgramName: i.pricing?.incentiveProgramName?.value ?? null,
    },
    budgets: Object.fromEntries(
      Object.entries(i.budgets ?? {}).map(([k, b]) => [
        k,
        { amount: b?.amount ?? null, notes: b?.notes || null },
      ]),
    ),
    proposalFormat: i.proposalFormat ?? null,
    notes: i.generalNotes ?? [],
    requirements: i.requirements,
    exclusions: i.exclusions,
  };
}

/** Existing workspace defaults, shown to the user — never silently applied. */
async function loadDisclosedDefaults(): Promise<DisclosedDefault[]> {
  try {
    const { getDb } = await import("@/lib/db");
    const { pricingSettings } = await import("@/server/db/schema");
    const db = await getDb();
    const [row] = await db.select().from(pricingSettings).limit(1);
    if (!row) return [];
    return [
      {
        label: "Labor billed rate",
        value: `$${Number(row.laborBilledRate).toFixed(2)} per hour`,
        laborRatePerHour: Number(row.laborBilledRate),
      },
      {
        label: "Material markup",
        value: `${(Number(row.materialMarkupPct) * 100).toFixed(0)}%`,
        markupPct: Math.round(Number(row.materialMarkupPct) * 10000) / 100,
      },
    ];
  } catch {
    return [];
  }
}
