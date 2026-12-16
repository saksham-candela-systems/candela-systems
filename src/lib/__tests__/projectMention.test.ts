import { describe, expect, it } from "vitest";
import { type MentionProject, resolveProjectMention } from "../projectMention";

const P: MentionProject[] = [
  {
    id: 1,
    name: "Greenfield LED Upgrade",
    customer: "Test 01",
    quoteNumber: "Q-00021",
  },
  {
    id: 2,
    name: "Greenfield LED Upgrade",
    customer: "Greenfield Mfg",
    quoteNumber: "Q-00020",
  },
  {
    id: 3,
    name: "Greenfield LED Upgrade001",
    customer: "Greenfield Mfg",
    quoteNumber: "Q-00017",
  },
  { id: 4, name: "Power and light", customer: "Acme", quoteNumber: "Q-00018" },
  {
    id: 5,
    name: "Riverside Warehouse",
    customer: "Riverside",
    quoteNumber: "Q-00030",
  },
];

describe("resolveProjectMention", () => {
  it("ignores general questions", () => {
    expect(
      resolveProjectMention(
        "What should I consider when comparing LED retrofit options?",
        P,
      ),
    ).toEqual({ kind: "none" });
  });

  it("never attaches on a topic that happens to be a project name", () => {
    expect(
      resolveProjectMention("Tips for power and light design in offices?", P)
        .kind,
    ).toBe("none");
  });

  it("resolves an explicit quote number on its own", () => {
    const r = resolveProjectMention("What's the payback on Q-00018?", P);
    expect(r).toEqual({ kind: "one", project: P[3] });
  });

  it("matches quote numbers regardless of zero padding", () => {
    const r = resolveProjectMention("tell me about q21", P);
    expect(r.kind).toBe("one");
  });

  it("resolves a unique full name with project intent", () => {
    const r = resolveProjectMention(
      "How is the Riverside Warehouse project priced?",
      P,
    );
    expect(r).toEqual({ kind: "one", project: P[4] });
  });

  it("resolves a quoted name without the word 'project'", () => {
    const r = resolveProjectMention('Summarise "Power and light" for me', P);
    expect(r).toEqual({ kind: "one", project: P[3] });
  });

  it("asks when two projects share the name", () => {
    const r = resolveProjectMention(
      "Explain the Greenfield LED Upgrade project",
      P,
    );
    expect(r.kind).toBe("ask");
    if (r.kind === "ask")
      expect(r.candidates.map((c) => c.id).sort()).toEqual([1, 2]);
  });

  it("prefers the more specific name", () => {
    const r = resolveProjectMention(
      "Explain the Greenfield LED Upgrade001 project",
      P,
    );
    expect(r).toEqual({ kind: "one", project: P[2] });
  });

  it("confirms a partial-word match instead of assuming it", () => {
    const r = resolveProjectMention("What about the Riverside job?", P);
    expect(r.kind).toBe("ask");
    if (r.kind === "ask") expect(r.candidates.map((c) => c.id)).toEqual([5]);
  });

  it("does not treat generic words as a project", () => {
    expect(
      resolveProjectMention(
        "Which LED upgrade project types pay back fastest?",
        P,
      ).kind,
    ).toBe("none");
  });

  it("asks when a quote number is unknown? no — it finds nothing", () => {
    expect(resolveProjectMention("What about quote Q-99999?", P).kind).toBe(
      "none",
    );
  });

  it("treats 'switch to <name>' as a project request and still asks when ambiguous", () => {
    const r = resolveProjectMention("switch to Greenfield LED Upgrade", P);
    expect(r.kind).toBe("ask");
    if (r.kind === "ask") expect(r.candidates.length).toBe(2);
  });

  it("asks on an ambiguous switch even with explicit instructions around it", () => {
    const r = resolveProjectMention(
      "Switch to the Greenfield LED Upgrade project and summarize it. If more than one project matches, ask me which one before using its data.",
      P,
    );
    expect(r.kind).toBe("ask");
  });
});
