import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HeaderFieldsEditor } from "@/components/quote/header-fields-editor";
import { defaultHeaderFields, type HeaderField } from "@/lib/documentHeader";

const CONTEXT = { estimatorEmail: "florita@candelasystems.com" };

/**
 * The editor is controlled, so these tests assert on the list it hands back —
 * that list is exactly what gets serialized and saved.
 */
function setup(fields: HeaderField[] = defaultHeaderFields()) {
  const onChange = vi.fn<(fields: HeaderField[]) => void>();
  render(
    <HeaderFieldsEditor
      fields={fields}
      onChange={onChange}
      context={CONTEXT}
    />,
  );
  return { onChange };
}

describe("HeaderFieldsEditor", () => {
  it("shows one row per line, with the token line's resolved text", () => {
    setup();
    expect(screen.getByDisplayValue("Candela Systems")).toBeInTheDocument();
    expect(screen.getByDisplayValue("(773) 794-1150")).toBeInTheDocument();
    // The value box holds the template; the row says what it prints.
    expect(screen.getByDisplayValue("{{estimator.email}}")).toBeInTheDocument();
    // Once on the row, once in the live preview beside the list.
    expect(screen.getAllByText("florita@candelasystems.com")).toHaveLength(2);
  });

  it("deletes the row the customer chose", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(screen.getByRole("button", { name: "Delete Phone" }));
    const next = onChange.mock.calls[0][0];
    expect(next.map((f) => f.value)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "{{estimator.email}}",
      "www.candelasystems.com",
    ]);
  });

  it("moves a row down", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(
      screen.getByRole("button", { name: "Move Company name down" }),
    );
    expect(onChange.mock.calls[0][0].map((f) => f.label)).toEqual([
      "Street address",
      "Company name",
      "City, state and ZIP",
      "Phone",
      "Estimator email",
      "Website",
    ]);
  });

  it("cannot move the first row up or the last row down", () => {
    setup();
    expect(
      screen.getByRole("button", { name: "Move Company name up" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Move Website down" }),
    ).toBeDisabled();
  });

  it("hides a row without deleting it", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    // Four rows are visible-and-hideable; the Phone row is the fourth.
    await user.click(screen.getAllByRole("button", { name: "Hide line" })[3]);
    const next = onChange.mock.calls[0][0];
    expect(next[3].visible).toBe(false);
    expect(next).toHaveLength(6);
  });

  it("renames a line without changing its id", async () => {
    const user = userEvent.setup();
    const fields = defaultHeaderFields();
    const { onChange } = setup(fields);
    const labelBox = screen.getByDisplayValue("Phone");
    await user.type(labelBox, "!");
    const next = onChange.mock.calls.at(-1)?.[0];
    expect(next?.[3].id).toBe(fields[3].id);
    expect(next?.[3].label).toBe("Phone!");
  });

  it("resets to the standard block", async () => {
    const user = userEvent.setup();
    const { onChange } = setup([
      {
        id: "only",
        label: "Name",
        value: "Something else",
        visible: true,
        kind: "text",
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Reset to default/ }));
    expect(onChange.mock.calls[0][0]).toEqual(defaultHeaderFields());
  });

  /**
   * These two exist because the menus crashed the whole editor the first time
   * they were opened in a browser: the "Value from the quote" heading was a
   * Base UI GroupLabel with no Group around it, which throws. Opening them is
   * the only thing that catches it.
   */
  it("adds a text line from the menu", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(screen.getByRole("button", { name: /Add line/ }));
    await user.click(await screen.findByText("Text line"));
    const next = onChange.mock.calls[0][0];
    expect(next).toHaveLength(7);
    expect(next[6]).toMatchObject({ kind: "text", value: "", visible: true });
  });

  it("adds a token line from the menu, already pointing at the token", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(screen.getByRole("button", { name: /Add line/ }));
    await user.click(await screen.findByText("Quote number"));
    expect(onChange.mock.calls[0][0][6]).toMatchObject({
      kind: "token",
      value: "{{quote.number}}",
    });
  });

  it("swaps a token row's value from the row's own picker", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(
      screen.getByRole("button", { name: "Choose a value from the quote" }),
    );
    await user.click(await screen.findByText("Customer name"));
    expect(onChange.mock.calls[0][0][4]).toMatchObject({
      kind: "token",
      value: "{{project.customer}}",
    });
  });

  it("stops adding lines at the cap", () => {
    const many: HeaderField[] = Array.from({ length: 12 }, (_, i) => ({
      id: `f${i}`,
      label: `Line ${i}`,
      value: `Value ${i}`,
      visible: true,
      kind: "text",
    }));
    setup(many);
    expect(screen.getByRole("button", { name: /Add line/ })).toBeDisabled();
    expect(screen.getByText("12 of 12 lines")).toBeInTheDocument();
  });

  it("says plainly when nothing would print", () => {
    setup([]);
    expect(screen.getByText("No header lines")).toBeInTheDocument();
    expect(screen.getByText("Nothing will be printed.")).toBeInTheDocument();
  });
});
