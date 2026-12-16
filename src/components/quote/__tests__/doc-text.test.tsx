import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DocText } from "@/components/quote/doc-text";

vi.mock("@/components/ui/markdown", () => ({
  Markdown: ({ children }: { children: string }) => (
    <span data-testid="markdown">{children}</span>
  ),
}));

const SCOPE = [
  "Candela Systems proposes to furnish and install high-efficiency LED lighting.",
  "",
  "Scope Below:",
  "- Install dimmable LED ballast bypass lamps in (212) classroom fixtures",
  "- Install LED ballast bypass lamps in (64) strip fixtures that will be non-dimming",
  "- Install (19) dimming toggle switches to operate the dimming classroom fixtures",
].join("\n");

describe("DocText", () => {
  it("renders the customer's bulleted scope as a real list", () => {
    render(<DocText text={SCOPE} />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent(
      "Install dimmable LED ballast bypass lamps in (212) classroom fixtures",
    );
    // The marker is drawn by the renderer, not left in the text.
    expect(items[0].textContent).not.toContain("- Install");
  });

  it("hangs a wrapped bullet under its text rather than under the dot", () => {
    render(<DocText text={"- one\n- two"} />);
    const [first] = screen.getAllByRole("listitem");
    expect(first.className).toContain("flex");
    const [dot, body] = Array.from(first.children) as HTMLElement[];
    expect(dot.textContent).toBe("•");
    expect(dot.className).toContain("shrink-0");
    expect(body.className).toContain("flex-1");
  });

  it("keeps the intro paragraph separate from the list", () => {
    const { container } = render(<DocText text={SCOPE} />);
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelectorAll("ul")).toHaveLength(1);
  });

  it("does not collapse the whole thing into one paragraph", () => {
    const { container } = render(<DocText text={SCOPE} />);
    const text = container.textContent ?? "";
    expect(text).not.toContain("fixtures - Install");
  });

  it("renders nothing for empty text", () => {
    const { container } = render(<DocText text="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders a single paragraph unchanged", () => {
    const { container } = render(<DocText text="One line of scope." />);
    expect(container.querySelectorAll("ul")).toHaveLength(0);
    expect(container).toHaveTextContent("One line of scope.");
  });

  it("keeps markdown rendering for terms and notes", () => {
    render(<DocText text={"- **Insurance:** $2,000,000"} markdown />);
    expect(screen.getByTestId("markdown")).toHaveTextContent(
      "**Insurance:** $2,000,000",
    );
  });

  it("applies an extra className without dropping the base type scale", () => {
    const { container } = render(
      <DocText text="text" className="min-w-0 flex-1" />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("min-w-0");
    expect(root.className).toContain("text-sm");
    expect(root.className).toContain("text-muted-foreground");
  });
});
