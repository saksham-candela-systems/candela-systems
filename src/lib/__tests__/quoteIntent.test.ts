import { describe, expect, it } from "vitest";
import {
  classifyQuoteIntent,
  relevantEarlierStatements,
} from "@/lib/quoteIntent";

const kind = (m: string) => classifyQuoteIntent(m).kind;

describe("classifyQuoteIntent", () => {
  it.each([
    "Create a draft turnkey proposal for ABC Manufacturing for 100 Product X fixtures, material cost $120 per fixture and installation labor $45 per fixture.",
    "Make me a proposal for 100 fixtures",
    "make me a quote",
    "Create a proposal",
    "Quote this job",
    "Can you make me a quote for the warehouse?",
    "Please draft an estimate for 40 high bays",
    "I need a quote for 100 fixtures",
    "Use Q-00018 to create a new proposal for 100 fixtures",
  ])("create: %s", (m) => expect(kind(m)).toBe("create"));

  it.each([
    "How do I prepare a quote?",
    "What should a lighting proposal include?",
    "What should a proposal include?",
    "Explain quote Q-00012",
    "Can you explain the proposal for ABC?",
    "Update the quote Q-00012 to add 10 fixtures",
    "Change the labor on this quote to $50",
    "Summarize our proposal for ABC",
    "Why is the quote total so high?",
    "What's a typical markup on LED retrofits?",
  ])("none: %s", (m) => expect(kind(m)).toBe("none"));

  it.each([
    "Proposal for ABC, 100 fixtures at $120",
    "quote stuff for 100 fixtures maybe",
  ])("ambiguous: %s", (m) => expect(kind(m)).toBe("ambiguous"));

  it("carries a prior quote reference", () => {
    expect(
      classifyQuoteIntent(
        "Use Q-00018 to create a new proposal for 100 fixtures",
      ),
    ).toEqual({
      kind: "create",
      sourceQuoteRef: "Q-00018",
    });
    expect(
      classifyQuoteIntent(
        "Create a proposal based on our last quote for ABC Manufacturing",
      ).sourceQuoteRef,
    ).toBe("based on our last quote for ABC Manufacturing");
  });

  it("carries only factual earlier user statements", () => {
    expect(
      relevantEarlierStatements([
        "What is a typical labor rate?",
        "The customer is ABC Manufacturing in Joliet, IL.",
        "thanks",
        "Exclude permits.",
      ]),
    ).toEqual([
      "The customer is ABC Manufacturing in Joliet, IL.",
      "Exclude permits.",
    ]);
  });
});
