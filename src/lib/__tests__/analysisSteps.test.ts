import { describe, it, expect } from "vitest";
import {
  ANALYSIS_STEPS,
  STALE_JOB_MS,
  analysisStep,
  describeAnalysisResult,
  isActiveStatus,
  isEmptyAnalysisResult,
  parseAnalysisSteps,
} from "@/lib/analysisSteps";

describe("ANALYSIS_STEPS", () => {
  it("gives every phase something to say, including why it exists", () => {
    for (const step of ANALYSIS_STEPS) {
      expect(step.label.length).toBeGreaterThan(0);
      expect(step.done.length).toBeGreaterThan(0);
      // The whole point of the panel is explaining the wait, so a phase
      // without a reason is a bug, not a style choice.
      expect(step.why.length).toBeGreaterThan(20);
    }
  });

  it("never moves the progress bar backwards", () => {
    const flow = ANALYSIS_STEPS.filter((s) => s.key !== "failed");
    for (let i = 1; i < flow.length; i++) {
      expect(flow[i].progress).toBeGreaterThanOrEqual(flow[i - 1].progress);
    }
    expect(flow[flow.length - 1].progress).toBe(100);
  });

  it("gives the AI call the widest span, because it is the long one", () => {
    const analysing = analysisStep("analysing");
    const translating = analysisStep("translating");
    expect(translating.progress - analysing.progress).toBeGreaterThan(30);
  });

  it("falls back to the first phase for an unknown key", () => {
    expect(analysisStep("nonsense").key).toBe("queued");
  });
});

describe("isActiveStatus", () => {
  it("counts only work that is actually outstanding", () => {
    expect(isActiveStatus("queued")).toBe(true);
    expect(isActiveStatus("running")).toBe(true);
    expect(isActiveStatus("succeeded")).toBe(false);
    expect(isActiveStatus("failed")).toBe(false);
    expect(isActiveStatus("cancelled")).toBe(false);
  });
});

describe("parseAnalysisSteps", () => {
  it("reads back a stored timeline", () => {
    const entries = parseAnalysisSteps(
      JSON.stringify([{ key: "queued", at: "2026-01-01T00:00:00.000Z" }]),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("queued");
  });

  it("never throws on anything malformed — a broken timeline must not break the panel", () => {
    expect(parseAnalysisSteps(null)).toEqual([]);
    expect(parseAnalysisSteps("")).toEqual([]);
    expect(parseAnalysisSteps("{oops")).toEqual([]);
    expect(parseAnalysisSteps('{"not":"an array"}')).toEqual([]);
    expect(parseAnalysisSteps('[1, null, {"no":"key"}]')).toEqual([]);
  });
});

describe("describeAnalysisResult", () => {
  it("does not report an empty read as '0 fixture lines'", () => {
    expect(
      describeAnalysisResult({ lines: [], costs: [], questions: [] }),
    ).toBe("Nothing to price in this document");
  });

  it("mentions costs and questions only when there are some", () => {
    expect(
      describeAnalysisResult({ lines: [1], costs: [], questions: [] }),
    ).toBe("1 fixture line");
    expect(
      describeAnalysisResult({ lines: [1, 2], costs: [1], questions: [1, 2] }),
    ).toBe("2 fixture lines · 1 other cost · 2 questions");
  });
});

describe("STALE_JOB_MS", () => {
  it("is longer than the slowest real read, so a working job is never stolen", () => {
    // The largest workbook seen took roughly a minute end to end.
    expect(STALE_JOB_MS).toBeGreaterThan(90_000);
    // …but short enough that a closed laptop doesn't strand a document.
    expect(STALE_JOB_MS).toBeLessThanOrEqual(10 * 60 * 1000);
  });
});

describe("isEmptyAnalysisResult", () => {
  it("treats a read that found nothing as its own outcome, not a success", () => {
    expect(isEmptyAnalysisResult(null)).toBe(true);
    expect(isEmptyAnalysisResult({ lines: [], costs: [] })).toBe(true);
    // Questions alone are not something to price.
    expect(
      isEmptyAnalysisResult({ lines: [], costs: [], questions: [1] }),
    ).toBe(true);
  });

  it("counts a cost-only document as a real result", () => {
    // A holiday-lighting or relamp job legitimately has no fixture lines at
    // all and its whole scope in the other-costs list.
    expect(isEmptyAnalysisResult({ lines: [], costs: [1] })).toBe(false);
    expect(isEmptyAnalysisResult({ lines: [1], costs: [] })).toBe(false);
  });

  it("says so plainly rather than reporting '0 fixture lines'", () => {
    expect(describeAnalysisResult({ lines: [], costs: [] })).toBe(
      "Nothing to price in this document",
    );
  });
});
