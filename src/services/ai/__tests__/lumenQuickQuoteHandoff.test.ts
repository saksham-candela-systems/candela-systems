import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const research = read("src/services/ai/lumenResearch.ts");
const service = read("src/services/db/quickQuoteService.ts");
const ask = research.slice(research.indexOf("export const askResearch"));

describe("Lumen → Quick Quote handoff is application logic", () => {
  it("classifies before any project lookup or model call", () => {
    const routed = ask.indexOf("classifyQuoteIntent(message)");
    expect(routed).toBeGreaterThan(0);
    expect(routed).toBeLessThan(ask.indexOf("resolveProjectMention(message"));
    expect(routed).toBeLessThan(ask.indexOf("answerConversation("));
    expect(ask).toContain("QUICK_QUOTE_ACK");
  });

  it("carries only the user's own earlier messages", () => {
    const build = research.slice(
      research.indexOf("async function buildHandoff"),
    );
    expect(build).toContain('eq(researchMessages.role, "user")');
  });

  it("creates the intake from the stored action, insert-or-get, never overwriting", () => {
    const start = service.slice(
      service.indexOf("export const startQuickQuoteFromLumen"),
    );
    expect(start).toContain("handoffKey");
    expect(start).toContain("researchConversations.ownerKey, owner.ownerKey");
    expect(start).toContain("onConflictDoNothing");
    expect(start).not.toContain("onConflictDoUpdate");
    expect(start).toContain("pendingExtraction: true");
    expect(start).not.toMatch(
      /generateQuickQuoteProposal|createProjectFromIntake/,
    );
  });

  it("an offer can only be answered on the latest message", () => {
    const offer = research.slice(
      research.indexOf("export const answerQuickQuoteOffer"),
    );
    expect(offer).toContain("last?.id === data.messageId");
  });
});
