/**
 * The HTTP Logs page as an authorized user sees it: rows, filters that are
 * sent to the server combined, pagination, the empty and error states, and
 * the detail panel with separate Request and Response sections.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/renderWithProviders";

const mocks = vi.hoisted(() => {
  const ok = {
    id: "aaaaaaaa-0000-0000-0000-000000000001",
    startedAt: "2026-10-22T07:07:50.123Z",
    method: "POST",
    url: "https://api.anthropic.com/v1/messages",
    responseStatus: 400,
    durationMs: 171,
    errorType: null,
    refId: "17",
    module: "lumen-research",
  };
  const failed = {
    id: "aaaaaaaa-0000-0000-0000-000000000002",
    startedAt: "2026-10-22T07:06:00.000Z",
    method: "GET",
    url: "https://nonexistent-host.invalid/v1?token=[REDACTED]",
    responseStatus: null,
    durationMs: 3,
    errorType: "connection_error",
    refId: null,
    module: "platform-auth",
  };
  return {
    ok,
    failed,
    listHttpLogs: vi.fn(),
    getHttpLog: vi.fn(),
  };
});

vi.mock("@/hooks/useCapabilities", () => ({
  useCapabilities: () => ({
    data: { databaseEnabled: true },
    isLoading: false,
  }),
}));

vi.mock("@/services/db/httpLogService", () => ({
  listHttpLogs: mocks.listHttpLogs,
  getHttpLog: mocks.getHttpLog,
  checkHttpLogAccess: vi.fn().mockResolvedValue({ allowed: true }),
}));

const { Route } = await import("@/routes/_protected/http-logs");
const Page = Route.options.component as () => React.ReactElement;

beforeEach(() => {
  mocks.listHttpLogs.mockReset();
  mocks.getHttpLog.mockReset();
  mocks.listHttpLogs.mockResolvedValue({
    items: [mocks.ok, mocks.failed],
    total: 120,
    page: 1,
    pageSize: 50,
    modules: ["lumen-research", "platform-auth"],
  });
});

describe("HTTP Logs page", () => {
  it("lists calls with status, network errors, duration, reference and module", async () => {
    renderWithProviders(<Page />);
    expect(
      await screen.findByText("https://api.anthropic.com/v1/messages"),
    ).toBeInTheDocument();
    expect(screen.getByText("2026-10-22 07:07:50")).toBeInTheDocument();
    expect(screen.getByText("400")).toBeInTheDocument();
    expect(screen.getByText("Connection failed")).toBeInTheDocument();
    expect(screen.getByText("171 ms")).toBeInTheDocument();
    expect(screen.getByText("17")).toBeInTheDocument();
    expect(screen.getAllByText("lumen-research").length).toBeGreaterThan(0);
    expect(screen.getByText(/1–50 of 120 calls/)).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
  });

  it("sends every filter together and resets to page 1", async () => {
    renderWithProviders(<Page />);
    await screen.findByText("Page 1 of 3");
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() =>
      expect(mocks.listHttpLogs).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ page: 2 }),
      }),
    );

    fireEvent.change(screen.getByPlaceholderText("e.g. anthropic.com"), {
      target: { value: "anthropic" },
    });
    fireEvent.change(screen.getByPlaceholderText("e.g. users/me"), {
      target: { value: "users/me" },
    });
    fireEvent.change(screen.getByPlaceholderText("Exact match"), {
      target: { value: "17" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));

    await waitFor(() =>
      expect(mocks.listHttpLogs).toHaveBeenLastCalledWith({
        data: expect.objectContaining({
          urlIncludes: "anthropic",
          urlExcludes: "users/me",
          refId: "17",
          page: 1,
        }),
      }),
    );
  });

  it("shows an empty state", async () => {
    mocks.listHttpLogs.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      modules: [],
    });
    renderWithProviders(<Page />);
    expect(await screen.findByText("No calls logged yet")).toBeInTheDocument();
  });

  it("shows an error state with the real reason and a retry", async () => {
    mocks.listHttpLogs.mockRejectedValue(
      new Error("Not authorized to view HTTP logs."),
    );
    renderWithProviders(<Page />);
    expect(
      await screen.findByText("Not authorized to view HTTP logs."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  it("opens a detail panel with Request and Response sections", async () => {
    mocks.getHttpLog.mockResolvedValue({
      ...mocks.ok,
      logDate: "2026-10-22",
      correlationId: "req_011",
      errorMessage: null,
      requestHeaders: {
        "x-api-key": "[REDACTED]",
        "content-type": "application/json",
      },
      requestBody: JSON.stringify({ model: "claude", max_tokens: 16 }),
      requestBodyTruncated: false,
      responseHeaders: { "request-id": "req_011" },
      responseBody:
        '{"type":"error","error":{"message":"credit balance is too low"}}',
      responseBodyTruncated: true,
    });
    renderWithProviders(<Page />);
    fireEvent.click(
      await screen.findByText("https://api.anthropic.com/v1/messages"),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      await within(panel).findByRole("heading", { name: /Request/ }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("heading", { name: /Response/ }),
    ).toBeInTheDocument();
    expect(within(panel).getByText("[REDACTED]")).toBeInTheDocument();
    // JSON is pretty-printed.
    expect(within(panel).getByText(/"max_tokens": 16/)).toBeInTheDocument();
    expect(within(panel).getByText("Truncated at 32 KB")).toBeInTheDocument();
    expect(within(panel).queryByTestId("curl-command")).toBeNull();
    expect(
      within(panel).getByText("req_011", { selector: "dd" }),
    ).toBeInTheDocument();
  });

  it("shows error details for a call that got no response", async () => {
    mocks.getHttpLog.mockResolvedValue({
      ...mocks.failed,
      logDate: "2026-10-22",
      correlationId: null,
      errorMessage: "TypeError: fetch failed (connect ECONNREFUSED)",
      requestHeaders: {},
      requestBody: null,
      requestBodyTruncated: false,
      responseHeaders: null,
      responseBody: null,
      responseBodyTruncated: false,
    });
    renderWithProviders(<Page />);
    fireEvent.click(await screen.findByText(/nonexistent-host\.invalid/));
    const panel = await screen.findByRole("dialog");
    expect(
      await within(panel).findByText("No response — Connection failed"),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/ECONNREFUSED/)).toBeInTheDocument();
  });
});
