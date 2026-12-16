import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TakeoffWorkspace } from "@/hooks/useTakeoff";
import { DrawingReadPanel } from "./drawing-read-panel";

const mocks = vi.hoisted(() => ({
  ws: null as unknown,
  add: vi.fn(),
  edit: vi.fn(),
  select: vi.fn(),
  start: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/hooks/useTakeoff", () => ({
  useTakeoffWorkspace: () => ({ data: mocks.ws }),
  useTakeoffDriver: () => ({
    processing: false,
    paused: false,
    log: [],
    setPaused: vi.fn(),
  }),
  useInvalidateTakeoff: () => mocks.invalidate,
}));
vi.mock("./takeoff-progress", () => ({
  TakeoffProgress: () => <p>Saved page coverage</p>,
}));
vi.mock("@/services/db/drawingReadService", () => ({
  locateDrawingRead: async () => ({
    fileId: 9,
    runId: 1,
    filename: "Plans.pdf",
    previousReads: [],
  }),
  addDrawingItems: mocks.add,
  applyDrawingChange: vi.fn(),
}));
vi.mock("@/services/db/takeoffService", () => ({
  createTakeoffRun: mocks.start,
  updateTakeoffRow: mocks.edit,
  reviewTakeoffRows: mocks.select,
  matchRunToCatalogue: async () => ({ offered: 0, none: 0 }),
  applyBestCatalogueRates: async () => ({ applied: 0, left: 0 }),
  chooseCatalogueRate: vi.fn(),
}));
vi.mock("@/services/db/catalogueService", () => ({
  getDisciplineRates: async () => ({
    electrical: { rate: 81, source: "default", scope: "default" },
    fire_alarm: { rate: 77.67, source: "default", scope: "default" },
    communications: { rate: 77.67, source: "default", scope: "default" },
  }),
  matchRunToLibrary: vi.fn(),
  selectLibraryMatch: vi.fn(),
  addRowToLibrary: vi.fn(),
  listLibrary: async () => [],
}));
vi.mock("@/services/db/fixtureSuggestionService", () => ({
  listFixtureSuggestions: async () => [
    { value: { ledRetrofit: "Approved luminaire" } },
  ],
}));

function workspace(qty: number | null = 3, status = "partial") {
  return {
    run: { id: 1, status },
    sheetRevision: 5,
    sheets: [
      {
        id: 7,
        fileId: 9,
        pageNumber: 12,
        sheetLabel: "E12",
        indexStatus: "done",
        legendStatus: "skipped",
        planStatus: "done",
        error: "Dense plan needs review",
      },
    ],
    detections: [{ rowId: "r1", sheetId: 7, note: "Three devices counted" }],
    rows: [
      {
        id: "r1",
        runId: 1,
        rowKey: "electrical|A|new",
        dwg: "E12",
        description: "Luminaire",
        qty,
        unit: "EA",
        itemKind: "fixture",
        reviewStatus: "proposed",
        sheetRowId: null,
        original: JSON.stringify({ qty }),
        manufacturer: null,
        model: null,
        fixtureType: null,
        spec: null,
        assumptions: null,
      },
    ],
  } as unknown as TakeoffWorkspace;
}
function show() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <DrawingReadPanel projectId={2} fileId={9} baseRevision={5} />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  (
    window as unknown as {
      happyDOM: { settings: { disableIframePageLoading: boolean } };
    }
  ).happyDOM.settings.disableIframePageLoading = true;
  mocks.ws = workspace();
  mocks.add
    .mockReset()
    .mockResolvedValue({ added: 1, rowIds: ["drawing-r1"], sheetRevision: 6 });
  mocks.edit.mockReset().mockResolvedValue({ ok: true });
  mocks.select.mockReset().mockResolvedValue({ ok: true });
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
  Element.prototype.scrollIntoView = vi.fn();
});

it("reviews partial results in place, exposes source page, and adds through the saved project path", async () => {
  show();
  await screen.findByRole("button", { name: "Read again" });
  fireEvent.click(screen.getByRole("button", { name: "Evidence" }));
  expect(screen.getByTitle("Drawing page 12")).toHaveAttribute(
    "src",
    "/api/files/9#page=12",
  );
  fireEvent.click(screen.getByRole("button", { name: /Add \d+ drawing item/ }));
  await waitFor(() =>
    expect(mocks.add).toHaveBeenCalledWith({
      data: { projectId: 2, runId: 1, rowIds: ["r1"], baseRevision: 5 },
    }),
  );
  expect(
    await screen.findByText("1 items added to this project."),
  ).toBeInTheDocument();
});

it("edits description, fractional measured quantity, unit and an explicitly chosen fixture", async () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  fireEvent.change(screen.getByLabelText("description"), {
    target: { value: "Reviewed run" },
  });
  fireEvent.change(screen.getByLabelText("Quantity"), {
    target: { value: "12.5" },
  });
  fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "LF" } });
  await screen.findByRole("option", { name: "Approved luminaire" });
  fireEvent.change(screen.getByLabelText("Existing fixture type"), {
    target: { value: "Approved luminaire" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save review changes" }));
  await waitFor(() =>
    expect(mocks.edit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rowId: "r1",
        patch: expect.objectContaining({
          description: "Reviewed run",
          qty: 12.5,
          unit: "LF",
          fixtureType: "Approved luminaire",
        }),
      }),
    }),
  );
  expect(mocks.edit.mock.calls[0][0].data.patch.materialRate).toBeUndefined();
});

it("blocks unresolved quantities and permits explicitly excluding them", async () => {
  mocks.ws = workspace(null);
  show();
  await screen.findByRole("button", { name: "Read again" });
  expect(
    screen.getByRole("button", { name: /Add \d+ drawing item/ }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Luminaire" }));
  return waitFor(() =>
    expect(mocks.select).toHaveBeenCalledWith({
      data: { projectId: 2, runId: 1, rowIds: ["r1"], action: "reject" },
    }),
  );
});

it("does not offer an empty or failed extraction for adding", () => {
  const ws = workspace(null, "failed");
  ws.rows = [];
  mocks.ws = ws;
  show();
  expect(screen.getByText("No usable items yet")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Add \d+ drawing item/ }),
  ).not.toBeInTheDocument();
});

it("marks previously added results and never selects them for another import", () => {
  const ws = workspace();
  ws.rows[0].sheetRowId = "drawing-r1";
  mocks.ws = ws;
  show();
  expect(screen.getByText("Already added")).toBeInTheDocument();
  expect(
    screen.getByRole("checkbox", { name: "Select Luminaire" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(
    screen.getByRole("button", { name: /Add \d+ drawing item/ }),
  ).toBeDisabled();
});
