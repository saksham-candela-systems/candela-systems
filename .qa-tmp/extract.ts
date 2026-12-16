import Anthropic from "@anthropic-ai/sdk";
import { aiExtractionSchema } from "@/lib/quickQuote";
import { readExtraction } from "@/lib/quickQuoteInstructions";
import { extractJsonObjects } from "@/services/ai/lumenProposer";
import { QUICK_QUOTE_SYSTEM_PROMPT, parseStrict } from "@/services/ai/quickQuoteExtract";

const REQ =
  "make me a one page quick proposal to retrofit and upgrade 100 light fixtures from fluorescent to LED lamps and drivers, material cost per fixture is $30, labor is $50 and misc. materials/recycling is $5 per fixture. Customer name is CBRE, location is Harold Washington Library in Chicago. Let me know what other information you need to develop this price and quote";
const client = new Anthropic({ apiKey: process.env.AIS_ANTHROPIC_API_KEY });
for (let run = 0; run < 3; run++) {
  const res = await client.messages.create({
    model: "claude-haiku-4-5",
    max_tokens: 2000,
    temperature: 0,
    system: QUICK_QUOTE_SYSTEM_PROMPT,
    messages: [{ role: "user", content: `Original request:\n${REQ}` }],
  });
  const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const parsed = parseStrict(text, extractJsonObjects, aiExtractionSchema);
  if (!parsed) {
    console.log("UNPARSED:", text);
    const raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
    console.log(JSON.stringify(aiExtractionSchema.safeParse(raw).error?.issues));
    continue;
  }
  try {
    const i = readExtraction({ request: REQ, clarifications: [], context: [], ai: parsed });
    console.log(
      JSON.stringify({
        lines: i.lines.map((l) => [l.existingFixture, l.product, l.quantity, l.material, l.labor]),
        costs: i.additionalCosts,
        q: i.questions.map((q) => q.question),
        pn: i.projectName.value,
        fmt: i.proposalFormat,
      }),
    );
  } catch (e) {
    console.log("THROW", e, JSON.stringify(parsed));
  }
}
