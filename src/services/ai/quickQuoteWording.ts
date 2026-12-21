/**
 * src/services/ai/quickQuoteWording.ts
 *
 * Server-only helper (not a server function): scope-of-work wording for a
 * Quick Quote proposal, written from the reviewed facts only. The AI text is
 * checked by `validateScopeWording`; anything unsupported (specs, warranties,
 * delivery dates, certifications, numbers not in the facts) is rejected and
 * the workspace's standard scope wording is used instead, disclosed as such.
 * Requirements and exclusions are appended verbatim either way.
 */

import type { QuickQuoteIntake } from "@/lib/quickQuote";

export type ScopeWording = { text: string; source: "ai" | "standard" };

export function scopeFacts(intake: QuickQuoteIntake): string {
  return [
    `Customer: ${intake.customer.value ?? ""}`,
    `Project: ${intake.projectName.value ?? ""}`,
    `Location: ${intake.location.value ?? ""}`,
    intake.project?.scopeSummary?.value
      ? `Scope: ${intake.project.scopeSummary.value}`
      : "",
    `Type: ${intake.scope.value === "labor_only" ? "labor-only installation (materials supplied by others)" : "turnkey: supply and installation"}`,
    `Lines: ${intake.lines
      .map(
        (l) =>
          `${l.quantity} × ${l.product ?? ""}${l.existingFixture ? ` replacing ${l.existingFixture}` : ""}`,
      )
      .join("; ")}`,
    intake.requirements.length
      ? `Requirements: ${intake.requirements.join("; ")}`
      : "",
    intake.exclusions.length
      ? `Exclusions: ${intake.exclusions.join("; ")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const SYSTEM = `Write the Scope of Work paragraph for a commercial lighting proposal.
Use ONLY the facts given. 2–4 plain sentences. Name the customer, project, location, whether it is turnkey (supply and install) or labor-only, and the fixtures with their quantities.
Do NOT mention prices, product specifications, wattage, warranties, guarantees, certifications, delivery or lead times, incentives, rebates or energy savings. Do not add any number that is not in the facts. No headings, no lists, no markdown.`;

export async function generateScopeWording(
  intake: QuickQuoteIntake,
): Promise<ScopeWording> {
  const { buildScopeText, DEFAULT_JURISDICTION_CLAUSE } = await import(
    "@/lib/quoteBoilerplate"
  );
  const { requirementsBlock, validateScopeWording } = await import(
    "@/lib/quickQuoteProposal"
  );
  const clause = await workspaceClause(DEFAULT_JURISDICTION_CLAUSE);
  const tail = requirementsBlock(intake);
  const withTail = (body: string) => (tail ? `${body}\n\n${tail}` : body);
  const standard = (): ScopeWording => ({
    text: withTail(
      buildScopeText(
        {
          name: intake.projectName.value,
          model: intake.scope.value === "labor_only" ? "labor" : "turnkey",
        },
        clause,
      ),
    ),
    source: "standard",
  });

  const apiKey =
    typeof process !== "undefined"
      ? process.env.AIS_ANTHROPIC_API_KEY
      : undefined;
  if (!apiKey) return standard();

  const facts = scopeFacts(intake);
  try {
    const { createAnthropicClient } = await import("@/server/httpLog");
    const client = await createAnthropicClient(apiKey, {
      module: "quick-quote-wording",
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await client.messages.create({
        model: "claude-haiku-4-5",
        max_tokens: 600,
        temperature: 0,
        system: SYSTEM,
        messages: [{ role: "user", content: facts }],
      });
      const text = res.content
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("")
        .trim();
      if (validateScopeWording(text, facts).length === 0) {
        const body = clause.trim() ? `${text} ${clause.trim()}` : text;
        return { text: withTail(body), source: "ai" };
      }
    }
  } catch {
    // fall through to the standard wording
  }
  return standard();
}

async function workspaceClause(fallback: string): Promise<string> {
  try {
    const { getDb } = await import("@/server/dbHandle");
    const { pricingSettings } = await import("@/server/db/schema");
    const db = await getDb();
    const [row] = await db
      .select({ c: pricingSettings.scopeJurisdictionClause })
      .from(pricingSettings)
      .limit(1);
    return row?.c ?? fallback;
  } catch {
    return fallback;
  }
}
