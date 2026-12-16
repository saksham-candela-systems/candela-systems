/**
 * src/services/ai/quoteContentGenerator.ts
 *
 * Generates project-specific quote content (scope, terms, internal notes,
 * and recommended model) using Claude, based on the extracted audit data.
 *
 * Key resolution: process.env.AIS_ANTHROPIC_API_KEY (same key as audit parser
 * and Lumen chat — platform-injected).
 *
 * Falls back to sensible generic content when the key is missing or the API
 * call fails. The quote build NEVER hard-fails because of this step.
 */

import { createServerFn } from "@tanstack/react-start";
import type { AuditFixture } from "./auditParser";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type QuoteContentInput = {
  customer: string | null;
  city: string | null;
  state: string | null;
  buildingType: string | null;
  utilityCompany: string | null;
  scope: string | null;
  model: "turnkey" | "labor";
  fixtureCount: number;
  fixtures: AuditFixture[];
};

export type QuoteContent = {
  scopeText: string;
  termsText: string;
  internalNotes: string;
  recommendedModel: "turnkey" | "labor";
  recommendedModelReason: string;
  /** true when the AI call was skipped or failed — caller should surface this */
  usedFallback: boolean;
};

// ─────────────────────────────────────────────────────────────────────────────
// Fallback generator (no API key or call failure)
// ─────────────────────────────────────────────────────────────────────────────

function buildFallback(input: QuoteContentInput): QuoteContent {
  const isTurnkey = input.model === "turnkey";
  const location =
    [input.city, input.state].filter(Boolean).join(", ") || "the project site";
  const customer = input.customer ?? "the customer";
  const utility = input.utilityCompany ?? "the local utility";
  const bldg = input.buildingType ?? "the facility";
  const fixCount = input.fixtureCount;

  const scopeText = isTurnkey
    ? `Candela Systems proposes to furnish all materials and perform all labor necessary to complete an LED lighting upgrade at ${customer} in ${location}. The scope of this contract includes removal and responsible recycling of all existing fluorescent and HID fixtures (${fixCount} total), supply and installation of premium LED replacements as specified in the Fixture Schedule, circuit testing, and verification of proper operation upon project completion. All work will be performed in accordance with NFPA 70 (NEC 2023) and applicable local jurisdiction requirements. ComEd incentive coordination is included where eligible.`
    : `Candela Systems will provide professional LED lighting installation services at ${customer} in ${location}. The scope of this contract covers removal and recycling of all existing fixtures (${fixCount} total), installation of LED fixtures and components supplied by the customer or ESCO, circuit testing, and commissioning. All electrical work will be performed by Illinois-licensed electricians in accordance with NFPA 70 (NEC 2023). A written commissioning report will be delivered within 5 business days of project completion.`;

  const termsText = isTurnkey
    ? `1. This quote is valid for 90 days from the date of issue. Prices are subject to change after expiration. ${utility} incentive amounts are estimates and subject to final program approval.

2. A deposit is required upon contract signing. Balance is due within 30 days of project completion.

3. Any changes to the scope of work must be agreed upon in writing prior to commencement. Change orders will be priced at current labor and material rates.

4. Candela Systems carries General Liability ($2M per occurrence), Workers' Compensation, and Auto Liability insurance. Certificates available upon request.

5. Warranty: All LED products carry the manufacturer's warranty (typically 5 years). Installation labor is warranted for 1 year from the date of completion.

6. Lamp and ballast disposal will comply with applicable Illinois EPA regulations. Recycling fees are included in the quoted price.

7. Existing wiring and circuit breakers must be in serviceable condition. Any required electrical upgrades are not included and will be quoted separately.`
    : `1. This quote is valid for 90 days from the date of issue. Prices are subject to change after expiration.

2. A deposit is required upon contract signing. Balance is due within 30 days of project completion.

3. Any changes to the scope of work must be agreed upon in writing prior to commencement. Change orders will be priced at current labor and material rates.

4. Candela Systems carries General Liability ($2M per occurrence), Workers' Compensation, and Auto Liability insurance. Certificates available upon request.

5. Warranty: Installation labor is warranted for 1 year from the date of completion. Product warranty is the responsibility of the supplying party.

6. Material substitution: Customer or ESCO may not substitute approved fixture models without prior written consent from Candela Systems. Unapproved substitutions may affect labor pricing.

7. Candela Systems will document any shipping damage or missing materials at the time of delivery. Claims for damaged or missing goods are the responsibility of the customer or ESCO.`;

  const internalNotes = `Fallback content — AI generation was unavailable at quote creation.\n\nReview all figures before sending:\n• Verify ceiling heights and access requirements for ${fixCount} fixtures at ${bldg}.\n• Confirm ${utility} incentive eligibility and current tier/rate.\n• Check labor-rate assumptions against current crew schedule.\n${isTurnkey ? "• Confirm material lead times before committing to project timeline.\n• Review margin target — typical turnkey margin is 18–22%." : "• Confirm material delivery schedule with ESCO before mobilization.\n• Verify fixture count against ESCO packing list on arrival."}`;

  return {
    scopeText,
    termsText,
    internalNotes,
    recommendedModel: input.model,
    recommendedModelReason: isTurnkey
      ? "Defaulting to turnkey — verify with customer whether they are supplying fixtures."
      : "Defaulting to labor-only — confirm ESCO/customer is supplying all materials.",
    usedFallback: true,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt builder
// ─────────────────────────────────────────────────────────────────────────────

function buildPrompt(input: QuoteContentInput, basePrompt?: string): string {
  const fixtureRows = input.fixtures
    .slice(0, 30) // cap to keep prompt concise
    .map(
      (f) =>
        `  - ${f.description} → ${f.ledRetrofit}, qty ${f.qty}, ${f.wattsBefore}W→${f.wattsAfter}W`,
    )
    .join("\n");

  const fixtureSection =
    input.fixtures.length > 0
      ? `Fixture schedule (${input.fixtureCount} total):\n${fixtureRows}${input.fixtures.length > 30 ? `\n  … and ${input.fixtures.length - 30} more rows` : ""}`
      : `Total fixture count: ${input.fixtureCount} (no per-row data available)`;

  const base =
    basePrompt ??
    `You are an expert estimating assistant for Candela Systems, a Chicago-area commercial LED lighting contractor. Generate quote content for a new project based on the data below.

INSTRUCTIONS:
Return a single valid JSON object (no markdown, no extra text) with these exact keys:

{
  "scopeText": "A 2-4 sentence scope-of-work paragraph written specifically for this building and fixture set. Reference the actual fixture types, quantities, and location. Mention ComEd incentives only if utility is ComEd. For labor-only: mention ESCO-supplied materials and commissioning report.",
  "termsText": "Numbered terms & conditions (clauses 1-7 or 1-9). Always include: validity period (90 days), deposit on signing (balance net 30), change orders in writing, insurance ($2M GL), warranty (5yr product / 1yr labor). Add job-specific clauses: exterior jobs should mention lift access, photocell verification, weather dependency; tenant jobs should mention after-hours work, COI requirements; labor-only must include material substitution rules and commissioning report timing; ComEd incentive disclaimer if applicable.",
  "internalNotes": "2-5 bullet-point internal review notes for the estimator. Should include margin reminders, labor-uplift flags, incentive-eligibility caveats, access/scheduling considerations, and any operating-hours assumptions — all specific to this project.",
  "recommendedModel": "turnkey or labor (choose based on the project data)",
  "recommendedModelReason": "One sentence explaining why this model is recommended for this specific project."
}

Be specific to the actual job — not generic boilerplate. Tailor the scope to the real fixture types. Keep termsText professional and legally sound.`;

  return `${base}

PROJECT DATA:
- Customer: ${input.customer ?? "Unknown"}
- Location: ${[input.city, input.state].filter(Boolean).join(", ") || "Chicago, IL"}
- Building type: ${input.buildingType ?? "Commercial facility"}
- Utility company: ${input.utilityCompany ?? "ComEd"}
- Project scope hint: ${input.scope ?? "LED lighting upgrade"}
- Project model: ${input.model === "turnkey" ? "Turnkey (Candela supplies materials + labor)" : "Labor-only (customer/ESCO supplies fixtures; Candela installs)"}
${fixtureSection}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Server function
// ─────────────────────────────────────────────────────────────────────────────

export const generateQuoteContent = createServerFn({ method: "POST" })
  .inputValidator((input: QuoteContentInput) => input)
  .handler(async ({ data }): Promise<QuoteContent> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("generate quote wording");

    const apiKey = process.env.AIS_ANTHROPIC_API_KEY;

    if (!apiKey) {
      console.log(
        "[quoteContentGenerator] No AIS_ANTHROPIC_API_KEY — using fallback content.",
      );
      return buildFallback(data);
    }

    try {
      const { loadPrompt } = await import("@/services/ai/promptLoader");
      const promptCfg = await loadPrompt("quote_content");
      const prompt = buildPrompt(data, promptCfg.content);

      const { loggedFetch } = await import("@/server/httpLog");
      const fetchLogged = loggedFetch({ module: "quote-content" });
      const response = await fetchLogged(
        "https://api.anthropic.com/v1/messages",
        {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: promptCfg.model,
            max_tokens: promptCfg.maxTokens,
            messages: [{ role: "user", content: prompt }],
          }),
        },
      );

      if (!response.ok) {
        throw new Error(`Anthropic API error: ${response.status}`);
      }

      const raw = (await response.json()) as {
        content: Array<{ type: string; text: string }>;
      };

      const text = raw.content.find((b) => b.type === "text")?.text ?? "";

      // Strip any markdown code fences
      const jsonText = text
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```\s*$/, "")
        .trim();

      const parsed = JSON.parse(jsonText) as {
        scopeText?: string;
        termsText?: string;
        internalNotes?: string;
        recommendedModel?: string;
        recommendedModelReason?: string;
      };

      const recommendedModel =
        parsed.recommendedModel === "labor" ? "labor" : "turnkey";

      return {
        scopeText: parsed.scopeText ?? buildFallback(data).scopeText,
        termsText: parsed.termsText ?? buildFallback(data).termsText,
        internalNotes:
          parsed.internalNotes ?? buildFallback(data).internalNotes,
        recommendedModel,
        recommendedModelReason:
          parsed.recommendedModelReason ??
          "Recommended based on project audit.",
        usedFallback: false,
      };
    } catch (err) {
      console.error(
        "[quoteContentGenerator] AI call failed — using fallback.",
        err,
      );
      return buildFallback(data);
    }
  });
