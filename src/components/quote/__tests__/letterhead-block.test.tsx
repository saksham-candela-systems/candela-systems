import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LetterheadBlock } from "@/components/quote/letterhead-block";
import {
  defaultHeaderFields,
  moveHeaderField,
  type HeaderField,
} from "@/lib/documentHeader";

const CONTEXT = {
  estimatorEmail: "florita@candelasystems.com",
  estimatorName: "Florita Ramirez",
  quoteNumber: "8703",
  customer: "Sanyam Nahta",
};

/** Every printed line, top to bottom, as the customer reads it. */
function printedLines(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>("span, p")).map(
    (el) => el.textContent?.trim() ?? "",
  );
}

describe("LetterheadBlock", () => {
  it("prints the header lines in order, one per line", () => {
    const { container } = render(
      <LetterheadBlock fields={defaultHeaderFields()} context={CONTEXT} />,
    );
    expect(printedLines(container)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "(773) 794-1150",
      "florita@candelasystems.com",
      "www.candelasystems.com",
    ]);
  });

  it("never prints the dead estimating@ mailbox", () => {
    const { container } = render(
      <LetterheadBlock fields={defaultHeaderFields()} context={CONTEXT} />,
    );
    expect(container).not.toHaveTextContent("estimating@");
  });

  it("gives the FIRST line the large treatment, whatever it says", () => {
    // The row is renamed and the list reordered: styling follows the
    // position, so nothing loses its look.
    const reordered = moveHeaderField(defaultHeaderFields(), 0, 1).map((f) =>
      f.label === "Street address" ? { ...f, label: "Where we are" } : f,
    );
    const { container } = render(
      <LetterheadBlock fields={reordered} context={CONTEXT} />,
    );
    const big = container.querySelector("span.text-lg");
    expect(big).toHaveTextContent("4555 N. Elston Avenue");
    // …and the company name, now second, is a plain muted line.
    const muted = Array.from(container.querySelectorAll("p")).map(
      (p) => p.textContent,
    );
    expect(muted[0]).toBe("Candela Systems");
  });

  it("drops a row the customer deleted, with no empty line left behind", () => {
    const withoutPhone = defaultHeaderFields().filter(
      (f) => f.value !== "(773) 794-1150",
    );
    const { container } = render(
      <LetterheadBlock fields={withoutPhone} context={CONTEXT} />,
    );
    expect(printedLines(container)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "florita@candelasystems.com",
      "www.candelasystems.com",
    ]);
    expect(container.querySelectorAll("p")).toHaveLength(4);
  });

  it("drops a hidden row and an unresolved token row", () => {
    const fields: HeaderField[] = [
      {
        id: "a",
        label: "Company name",
        value: "Candela Systems",
        visible: true,
        kind: "text",
      },
      {
        id: "b",
        label: "Phone",
        value: "(773) 794-1150",
        visible: false,
        kind: "text",
      },
      {
        id: "c",
        label: "Estimator email",
        value: "{{estimator.email}}",
        visible: true,
        kind: "token",
      },
    ];
    const { container } = render(<LetterheadBlock fields={fields} />);
    expect(printedLines(container)).toEqual(["Candela Systems"]);
  });

  it("prints a line the customer added", () => {
    const fields: HeaderField[] = [
      ...defaultHeaderFields(),
      {
        id: "cell",
        label: "Cell",
        value: "Cell · 847-452-4563",
        visible: true,
        kind: "text",
      },
    ];
    render(<LetterheadBlock fields={fields} context={CONTEXT} />);
    expect(screen.getByText("Cell · 847-452-4563")).toBeInTheDocument();
  });

  it("renders nothing at all when there are no lines", () => {
    const { container } = render(<LetterheadBlock fields={[]} />);
    expect(container.querySelectorAll("p, span")).toHaveLength(0);
  });
});
