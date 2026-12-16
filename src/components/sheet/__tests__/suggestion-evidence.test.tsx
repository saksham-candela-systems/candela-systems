import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SuggestionEvidence } from "@/components/sheet/suggestion-evidence";
import type { FixtureSuggestion } from "@/lib/fixtureLibrary";

const VALUES = {
  description: "2x4 3-Lamp Fluorescent Troffer",
  ledRetrofit: "LED Retrofit Kit, 40W",
  laborMinutes: 30,
  materialCost: 48,
  wattsBefore: 96,
  wattsAfter: 40,
};

function history(evidence: FixtureSuggestion["evidence"]): FixtureSuggestion {
  return { value: VALUES, source: "history", evidence, timesUsed: 3 };
}

describe("a suggestion learned from the company's own quotes", () => {
  it("names the project and links to it, so it can be checked", () => {
    render(
      <SuggestionEvidence
        suggestion={history([
          {
            label: "from",
            detail: "ASA Rogers Park",
            projectId: 7,
            quoteId: 70,
            occurredAt: new Date("2026-09-04").toISOString(),
          },
        ])}
      />,
    );
    const link = screen.getByRole("link", { name: /ASA Rogers Park/ });
    expect(link).toHaveAttribute("href", "/quote/7");
    // Opening it must not lose the half-built sheet behind it.
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("reads as one line: the project, the date, and how many projects", () => {
    render(
      <SuggestionEvidence
        suggestion={history([
          {
            label: "from",
            detail: "ASA Rogers Park",
            projectId: 7,
            occurredAt: new Date("2026-09-04").toISOString(),
          },
          { label: "used in", detail: "3 projects" },
          { label: "", detail: "$44–$52 across 3 projects" },
        ])}
      />,
    );
    const text =
      document
        .querySelector("[data-suggestion-evidence]")
        ?.textContent?.replace(/\s+/g, " ") ?? "";
    // Formatted with the runner's own locale, so the assertion asks for the
    // same thing the component asks for rather than hard-coding a format.
    const expectedDate = new Date("2026-09-04").toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
    });
    expect(text).toContain(`from ASA Rogers Park, ${expectedDate}`);
    expect(text).toContain("used in 3 projects");
    // A fact that reads as itself gets no lead-in.
    expect(text).toContain("· $44–$52 across 3 projects");
  });

  it("shows a fact without a project as plain text, not a dead link", () => {
    render(
      <SuggestionEvidence
        suggestion={history([{ label: "used in", detail: "2 projects" }])}
      />,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText(/2 projects/)).toBeVisible();
  });

  it("falls back to naming its source when there is no evidence", () => {
    render(<SuggestionEvidence suggestion={history([])} />);
    expect(screen.getByText("From a job you have quoted before")).toBeVisible();
    expect(
      document.querySelector('[data-suggestion-evidence="history"]'),
    ).not.toBeNull();
  });
});

describe("a generic library suggestion", () => {
  const library: FixtureSuggestion = {
    value: VALUES,
    source: "library",
    evidence: [],
    timesUsed: 0,
  };

  it("says plainly that it is not the company's pricing", () => {
    render(<SuggestionEvidence suggestion={library} />);
    expect(
      screen.getByText("Typical figures — not your pricing"),
    ).toBeVisible();
  });

  it("is distinguishable from history without reading the words", () => {
    const { container } = render(<SuggestionEvidence suggestion={library} />);
    expect(
      container.querySelector('[data-suggestion-evidence="library"]'),
    ).not.toBeNull();
    // Different marker, different styling — the two are told apart at a glance.
    const { container: own } = render(
      <SuggestionEvidence suggestion={history([])} />,
    );
    expect(
      container.querySelector("[data-suggestion-evidence]")?.className,
    ).not.toBe(own.querySelector("[data-suggestion-evidence]")?.className);
  });

  it("tolerates a source from a newer version rather than crashing the sheet", () => {
    render(
      <SuggestionEvidence
        // @ts-expect-error — deliberately a source this build doesn't know.
        suggestion={{ value: VALUES, source: "price_list", evidence: [] }}
      />,
    );
    expect(screen.getByText(/Typical figures/)).toBeVisible();
  });
});
