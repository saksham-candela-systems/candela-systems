import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildResearchSystemPrompt,
  extractSources,
  sanitizeReply,
} from "../lumenResearch";
import { NUMERIC_CONSISTENCY_RULES } from "@/lib/lumenNumericRules";

describe("buildResearchSystemPrompt", () => {
  it("is a general prompt when no project is attached", () => {
    const p = buildResearchSystemPrompt({
      projectFacts: null,
      projectLabel: null,
      searchAvailable: true,
    });
    expect(p).toMatch(/open-ended conversation/);
    expect(p).toMatch(/None\. This is a general conversation/);
    expect(p).not.toMatch(/this specific quote/);
  });

  it("includes project facts only when attached", () => {
    const p = buildResearchSystemPrompt({
      projectFacts: "## Project: Riverside",
      projectLabel: "Riverside (Q-00030)",
      searchAvailable: true,
    });
    expect(p).toContain("## Project: Riverside");
    expect(p).toContain("Riverside (Q-00030)");
  });

  it("says live info can't be verified when search is unavailable", () => {
    const p = buildResearchSystemPrompt({
      projectFacts: null,
      projectLabel: null,
      searchAvailable: false,
    });
    expect(p).toMatch(/can't verify live information/);
    expect(p).toMatch(/Never invent sources/);
  });

  it("is read-only", () => {
    const p = buildResearchSystemPrompt({
      projectFacts: null,
      projectLabel: null,
      searchAvailable: true,
    });
    expect(p).toMatch(/read-only/);
  });
});

describe("extractSources", () => {
  it("uses only real citations, deduplicated", () => {
    const s = extractSources([
      {
        type: "text",
        text: "a",
        citations: [
          { url: "https://a.example/x", title: "A" },
          { url: "https://a.example/x", title: "A again" },
        ],
      },
      {
        type: "text",
        text: "b",
        citations: [{ url: "javascript:alert(1)", title: "bad" }],
      },
    ]);
    expect(s).toEqual([{ url: "https://a.example/x", title: "A" }]);
  });

  it("falls back to search results when nothing was cited", () => {
    const s = extractSources([
      {
        type: "web_search_tool_result",
        content: [
          { type: "web_search_result", url: "https://b.example", title: "B" },
        ],
      },
      { type: "text", text: "no cites" },
    ]);
    expect(s).toEqual([{ url: "https://b.example", title: "B" }]);
  });

  it("returns nothing when no search happened", () => {
    expect(extractSources([{ type: "text", text: "hello" }])).toEqual([]);
  });
});

describe("history separation", () => {
  // Comments explain the separation by naming the other table; strip them.
  const src = readFileSync("src/services/ai/lumenResearch.ts", "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  it("never touches the quote/costing conversation table", () => {
    expect(src).not.toMatch(/lumenMessages|lumen_messages/);
  });
  it("scopes every conversation read to its owner", () => {
    expect(src).toMatch(/eq\(researchConversations\.ownerKey/);
  });
});

describe("sanitizeReply", () => {
  const allowed = new Set(["https://real.example/a"]);
  it("drops a hand-written sources section", () => {
    expect(
      sanitizeReply("Answer.\n\n**Sources:**\n- https://x.example", allowed),
    ).toBe("Answer.");
  });
  it("unlinks a URL no search returned, keeps a real one", () => {
    const out = sanitizeReply(
      "See [fake](https://fake.example) and [real](https://real.example/a).",
      allowed,
    );
    expect(out).toBe("See fake and [real](https://real.example/a).");
  });
  it("removes a bare invented URL", () => {
    expect(
      sanitizeReply("Visit https://made-up.example now", allowed),
    ).not.toContain("made-up");
  });
});

describe("numerical consistency rules", () => {
  it("are in the research prompt, with or without a project", () => {
    for (const projectFacts of [null, "## Project: X"]) {
      const p = buildResearchSystemPrompt({
        projectFacts,
        projectLabel: projectFacts ? "X" : null,
        searchAvailable: false,
      });
      expect(p).toContain(NUMERIC_CONSISTENCY_RULES);
    }
  });

  it("cover range boundaries, like-for-like scenarios and changed estimates", () => {
    expect(NUMERIC_CONSISTENCY_RULES).toMatch(/actual\s+boundaries/);
    expect(NUMERIC_CONSISTENCY_RULES).toMatch(/equivalent terms/);
    expect(NUMERIC_CONSISTENCY_RULES).toMatch(
      /differs from an earlier estimate/,
    );
  });

  it("are in the project Q&A prompt too", () => {
    const src = readFileSync("src/server/lumenProjectContext.ts", "utf8");
    expect(src).toMatch(/\$\{NUMERIC_CONSISTENCY_RULES\}/);
  });
});

describe("choosing a project from 'which one?'", () => {
  const src = readFileSync("src/services/ai/lumenResearch.ts", "utf8");
  it("only accepts a project the question offered", () => {
    expect(src).toMatch(/offered\.some\(\(c\) => c\.id === project\.id\)/);
  });
  it("records the choice as the user's own message", () => {
    expect(src).toMatch(/content: `Use \$\{project\.name\}/);
  });
});

describe("research prompt: dates and inputs", () => {
  const p = buildResearchSystemPrompt({
    projectFacts: null,
    projectLabel: null,
    searchAvailable: true,
    today: "2026-10-21",
  });
  it("carries today's date and labels older years as historical", () => {
    expect(p).toContain("Today's date is 2026-10-21");
    expect(p).toMatch(/HISTORICAL/);
  });
  it("requires inputs before conclusions", () => {
    expect(p).toMatch(/Hours per day is not annual hours/);
  });
});
