/**
 * The justification attached to a suggested price.
 *
 * `buildHistoryEvidence` is pure so this needs no database: the SQL's only
 * job is to hand over the past lines behind one suggestion.
 */
import { describe, expect, it } from "vitest";
import {
  buildHistoryEvidence,
  historyConfidence,
  type HistoryOccurrence,
} from "../fixtureSuggestionService";

const at = (iso: string) => new Date(iso).toISOString();

function line(overrides: Partial<HistoryOccurrence> = {}): HistoryOccurrence {
  return {
    projectId: 1,
    quoteId: 11,
    projectName: "ASA Rogers Park",
    usedAt: at("2026-09-04"),
    materialCost: 48,
    ...overrides,
  };
}

describe("buildHistoryEvidence", () => {
  it("names the project the price was last quoted on, and links to it", () => {
    const evidence = buildHistoryEvidence([
      line({ projectId: 7, quoteId: 70, projectName: "ASA Rogers Park" }),
    ]);
    const last = evidence[0];
    expect(last.label).toBe("from");
    expect(last.detail).toBe("ASA Rogers Park");
    // The ids are what make it openable rather than just readable.
    expect(last.projectId).toBe(7);
    expect(last.quoteId).toBe(70);
    expect(last.occurredAt).toBe(at("2026-09-04"));
  });

  it("picks the most recent project, not the first row it saw", () => {
    const evidence = buildHistoryEvidence([
      line({
        projectId: 1,
        projectName: "Older Job",
        usedAt: at("2025-01-05"),
      }),
      line({
        projectId: 2,
        projectName: "Newer Job",
        usedAt: at("2026-08-30"),
      }),
      line({
        projectId: 3,
        projectName: "Middle Job",
        usedAt: at("2026-02-14"),
      }),
    ]);
    expect(evidence[0].detail).toBe("Newer Job");
    expect(evidence[0].projectId).toBe(2);
  });

  it("counts distinct projects, not lines — one job is an anecdote", () => {
    const evidence = buildHistoryEvidence([
      line({ projectId: 1 }),
      line({ projectId: 1 }),
      line({ projectId: 2 }),
    ]);
    expect(evidence.find((e) => e.label === "used in")?.detail).toBe(
      "2 projects",
    );
  });

  it("says '1 project' rather than '1 projects'", () => {
    const evidence = buildHistoryEvidence([line({ projectId: 4 })]);
    expect(evidence.find((e) => e.label === "used in")?.detail).toBe(
      "1 project",
    );
  });

  it("shows the spread behind the median", () => {
    const evidence = buildHistoryEvidence([
      line({ materialCost: 44 }),
      line({ materialCost: 48 }),
      line({ materialCost: 52 }),
    ]);
    // One project, three lines: "across 1 project" would say nothing.
    expect(evidence.at(-1)?.detail).toBe("$44–$52 across 3 lines");
    expect(evidence.at(-1)?.label).toBe("");
  });

  it("does not print a range when every line agrees", () => {
    const evidence = buildHistoryEvidence([
      line({ materialCost: 48 }),
      line({ materialCost: 48 }),
    ]);
    // "$48–$48" would read like a bug.
    expect(evidence.some((e) => e.detail.includes("–"))).toBe(false);
  });

  it("ignores lines with no material cost when describing the spread", () => {
    const evidence = buildHistoryEvidence([
      line({ materialCost: null }),
      line({ materialCost: 40 }),
      line({ materialCost: 60 }),
    ]);
    expect(evidence.at(-1)?.detail).toBe("$40–$60 across 2 lines");
  });

  it("degrades to what it can resolve rather than failing", () => {
    // A line whose quote or project was deleted still teaches the price; it
    // just cannot name a job.
    const evidence = buildHistoryEvidence([
      line({ projectId: null, quoteId: null, projectName: null }),
    ]);
    expect(evidence.some((e) => e.label === "from")).toBe(false);
    expect(evidence.some((e) => e.projectId != null)).toBe(false);
  });

  it("returns nothing at all when there is nothing to say", () => {
    expect(buildHistoryEvidence([])).toEqual([]);
    expect(
      buildHistoryEvidence([
        {
          projectId: null,
          quoteId: null,
          projectName: null,
          usedAt: null,
          materialCost: null,
        },
      ]),
    ).toEqual([]);
  });

  it("skips a project with no name but keeps the count", () => {
    const evidence = buildHistoryEvidence([
      line({ projectId: 9, projectName: "   " }),
    ]);
    expect(evidence.some((e) => e.label === "from")).toBe(false);
    expect(evidence.find((e) => e.label === "used in")?.detail).toBe(
      "1 project",
    );
  });
});

describe("historyConfidence", () => {
  it("grows with the number of projects behind it, and saturates", () => {
    expect(historyConfidence(0)).toBe(0);
    expect(historyConfidence(1)).toBeCloseTo(0.2);
    expect(historyConfidence(5)).toBe(1);
    expect(historyConfidence(50)).toBe(1);
  });
});

describe("the spread counts what makes it meaningful", () => {
  it("counts projects when the same fixture was priced on several jobs", () => {
    const evidence = buildHistoryEvidence([
      line({ projectId: 1, materialCost: 44 }),
      line({ projectId: 2, materialCost: 48 }),
      line({ projectId: 3, materialCost: 52 }),
    ]);
    expect(evidence.at(-1)?.detail).toBe("$44–$52 across 3 projects");
  });

  it("counts only the projects that actually carried a price", () => {
    const evidence = buildHistoryEvidence([
      line({ projectId: 1, materialCost: 44 }),
      line({ projectId: 2, materialCost: 52 }),
      // No price on this line, so its project is not part of the spread.
      line({ projectId: 3, materialCost: null }),
    ]);
    expect(evidence.at(-1)?.detail).toBe("$44–$52 across 2 projects");
  });

  it("reads the whole line the way the customer asked for it", () => {
    const evidence = buildHistoryEvidence([
      line({ projectId: 1, projectName: "ASA Rogers Park", materialCost: 44 }),
      line({ projectId: 2, projectName: "Elston Depot", materialCost: 52 }),
    ]);
    expect(evidence.map((e) => `${e.label} ${e.detail}`.trim())).toEqual([
      "from Elston Depot",
      "used in 2 projects",
      "$44–$52 across 2 projects",
    ]);
  });
});
