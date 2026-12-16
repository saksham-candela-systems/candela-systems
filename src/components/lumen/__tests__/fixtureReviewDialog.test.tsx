/**
 * COMPONENT tests (happy-dom, mocked server functions): pasting a table into
 * the confirmation keeps its structure; "Create draft quote" opens the table
 * review instead of creating; "Confirm and create draft" stays disabled
 * until every unclear / missing cell and unit is settled; the corrected
 * values are what gets sent, once.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FixtureReview } from "@/lib/fixtureTable";
import { renderWithProviders } from "@/test/renderWithProviders";

const svc = vi.hoisted(() => ({
  create: vi.fn(),
  preview: vi.fn(),
}));
vi.mock("@/services/db/lumenDraftService", () => ({
  createLumenDraftQuote: svc.create,
  previewLumenTable: svc.preview,
  getLumenDraftSetup: async () => ({
    limits: { maxFiles: 10, maxFileBytes: 10 * 1024 * 1024 },
    storageReady: true,
    aiConfigured: true,
    documentReadingOff: null,
  }),
  removeLumenDraftAttachment: vi.fn(),
  uploadLumenDraftAttachment: vi.fn(),
}));

const { CreateDraftDialog } = await import(
  "@/components/lumen/create-draft-dialog"
);

const TABLE = [
  "| Existing Fixture | Replacement | Qty | Material | Labor/Fixture |",
  "| --- | --- | --- | --- | --- |",
  "| 2x4 Troffer | LED Panel | 10 | $1,000 | $45 |",
  "| Exit Sign | LED Exit | 4 |  | $30 |",
].join("\n");
const REQUEST = `Create a draft turnkey quote for Acme at 1 Main St.\n${TABLE}`;

function open(request = REQUEST) {
  const onCreated = vi.fn();
  renderWithProviders(
    <CreateDraftDialog
      request={request}
      earlier={[]}
      onCancel={vi.fn()}
      onCreated={onCreated}
    />,
  );
  return { onCreated };
}

beforeEach(() => {
  svc.create.mockReset();
  svc.preview.mockReset();
  svc.create.mockResolvedValue({
    destination: { kind: "form_draft", draftId: 7 },
    formDraftId: 7,
    alreadyCreated: false,
    openIssues: 0,
  });
});

describe("table review in the confirmation dialog", () => {
  it("reviews before creating, blocks until settled, then sends the corrected table once", async () => {
    const { onCreated } = open();
    fireEvent.click(screen.getByRole("button", { name: "Create draft quote" }));
    await screen.findByTestId("fixture-review");
    expect(svc.create).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", {
      name: "Confirm and create draft",
    });
    expect(confirm).toBeDisabled();
    // The material column's unit is asked once, for the column.
    expect(
      screen.getByText(/Is “Material” per fixture, per hour or a total/),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Unit for column Material"), {
      target: { value: "per_fixture" },
    });
    // The blank material cell: still blocking until filled or acknowledged.
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Row 2 Material"), {
      target: { value: "$80" },
    });
    // A user correction to an extracted cell.
    fireEvent.change(screen.getByLabelText("Row 1 Qty"), {
      target: { value: "12" },
    });
    await waitFor(() => expect(confirm).not.toBeDisabled());
    fireEvent.click(confirm);
    fireEvent.click(confirm); // a double click doesn't create twice
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(svc.create).toHaveBeenCalledTimes(1);
    const sent = svc.create.mock.calls[0][0].data;
    expect(sent.request).toBe(REQUEST);
    const t = sent.reviewedTable as FixtureReview;
    expect(t.columns[3]).toMatchObject({
      field: "material",
      unit: "per_fixture",
    });
    expect(t.rows[0].cells[2]).toMatchObject({ raw: "12", status: "user" });
    expect(t.rows[0].cells[3]).toMatchObject({ raw: "$1,000", status: "read" });
    expect(t.rows[1].cells[3]).toMatchObject({ raw: "$80", status: "user" });
  });

  it("'not available' leaves a blank unknown instead of requiring a value", async () => {
    open(REQUEST.replace("| Material |", "| Material/Fixture |"));
    fireEvent.click(screen.getByRole("button", { name: "Create draft quote" }));
    await screen.findByTestId("fixture-review");
    const confirm = screen.getByRole("button", {
      name: "Confirm and create draft",
    });
    expect(confirm).toBeDisabled();
    fireEvent.click(
      screen.getByLabelText("Row 2 Material/Fixture not available"),
    );
    await waitFor(() => expect(confirm).not.toBeDisabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(svc.create).toHaveBeenCalled());
    const t = svc.create.mock.calls[0][0].data.reviewedTable as FixtureReview;
    expect(t.rows[1].cells[3]).toMatchObject({ raw: "", acknowledged: true });
  });

  it("an unrecoverable run-together table offers to paste again, never a draft", async () => {
    svc.preview.mockResolvedValue({
      review: {
        version: 1,
        kind: "collapsed",
        columns: [],
        rows: [],
        rowsRecovered: false,
        sourceText:
          "#Existing FixtureQtyMaterial1Troffer10$4020$302Exit4$30$20",
      },
      aiConfigured: true,
    });
    open(
      "Quote for Acme.\n#Existing FixtureQtyMaterial1Troffer10$4020$302Exit4$30$20",
    );
    fireEvent.click(screen.getByRole("button", { name: "Create draft quote" }));
    await screen.findByTestId("fixture-review-unrecoverable");
    expect(
      screen.getByRole("button", { name: "Confirm and create draft" }),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Paste the table again" }),
    );
    expect(screen.getByLabelText("Your request")).toBeTruthy();
    expect(svc.create).not.toHaveBeenCalled();
  });

  it("a request without a table is created directly, as before", async () => {
    open("Create a draft for Acme: 10 troffers to LED panels.");
    fireEvent.click(screen.getByRole("button", { name: "Create draft quote" }));
    await waitFor(() => expect(svc.create).toHaveBeenCalledTimes(1));
    expect(svc.create.mock.calls[0][0].data.reviewedTable).toBeNull();
  });

  it("pasting a spreadsheet selection keeps rows and columns", () => {
    open("Quote for Acme:");
    const box = screen.getByLabelText("Your request") as HTMLTextAreaElement;
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.paste(box, {
      clipboardData: {
        getData: (t: string) =>
          t === "text/html"
            ? "<table><tr><td>Existing Fixture</td><td>Qty</td><td>Material/Fixture</td></tr><tr><td>Troffer</td><td>10</td><td>$1,000</td></tr><tr><td>Exit</td><td></td><td>$5</td></tr></table>"
            : "Existing Fixture\tQty\tMaterial/Fixture\nTroffer\t10\t$1,000\nExit\t\t$5",
      },
    });
    expect(box.value).toBe(
      [
        "Quote for Acme:",
        "| Existing Fixture | Qty | Material/Fixture |",
        "| --- | --- | --- |",
        "| Troffer | 10 | $1,000 |",
        "| Exit |  | $5 |",
      ].join("\n"),
    );
  });
});
