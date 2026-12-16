import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";
import { Route } from "@/routes/_protected/approvals";

// ---------------------------------------------------------------------------
// Hoist mock data so it is available when vi.mock factories run
// ---------------------------------------------------------------------------

const {
  PENDING_ROW,
  APPROVED_ROW,
  CHANGES_ROW,
  mockApprove,
  mockRequestChanges,
} = vi.hoisted(() => {
  const PENDING_ROW = {
    id: 1,
    status: "pending" as const,
    flaggedBy: "Rachel Okonkwo",
    note: "Bank legal requires updated COI for after-hours access.",
    createdAt: new Date("2026-07-10T09:44:04.448Z"),
    resolvedAt: null,
    quoteId: 2,
    quoteNumber: "Q-00002",
    quoteStatus: "flagged",
    projectId: 2,
    projectName: "Wells Fargo Branch – Hoffman Estates",
    referenceCode: "IL-20260305-WFH",
    customer: "Wells Fargo Bank",
    address: "123 Main St",
    city: "Hoffman Estates",
    state: "IL",
  };
  const APPROVED_ROW = {
    id: 2,
    status: "approved" as const,
    flaggedBy: "Derek Santana",
    note: "Approved by CVS regional FM.",
    createdAt: new Date("2026-07-10T09:44:04.465Z"),
    resolvedAt: new Date("2026-02-21T00:00:00.000Z"),
    quoteId: 3,
    quoteNumber: "Q-00003",
    quoteStatus: "sent",
    projectId: 3,
    projectName: "CVS Pharmacy – North Clark St",
    referenceCode: "IL-20260218-CVS",
    customer: "CVS Pharmacy",
    address: "456 N Clark St",
    city: "Chicago",
    state: "IL",
  };
  const CHANGES_ROW = {
    id: 3,
    status: "changes" as const,
    flaggedBy: "Melissa Tran",
    note: "Change order CO-001 under review.",
    createdAt: new Date("2026-07-10T09:44:04.481Z"),
    resolvedAt: null,
    quoteId: 4,
    quoteNumber: "Q-00004",
    quoteStatus: "sent",
    projectId: 4,
    projectName: "Cinemark – Joliet 14-Screen Multiplex",
    referenceCode: "IL-20260110-CNK",
    customer: "Cinemark",
    address: "789 W Jefferson St",
    city: "Joliet",
    state: "IL",
  };
  return {
    PENDING_ROW,
    APPROVED_ROW,
    CHANGES_ROW,
    mockApprove: vi.fn().mockResolvedValue({ id: 1, status: "approved" }),
    mockRequestChanges: vi.fn().mockResolvedValue({ id: 1, status: "changes" }),
  };
});

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

/**
 * Approving is offered to every signed-in workspace member — there are no
 * roles to consult. Stubbed so the page has a name to render.
 */
vi.mock("@/hooks/useViewer", () => ({
  useViewer: () => ({
    data: { authenticated: true, name: "Dana Reyes", email: "d@example.com" },
    isLoading: false,
  }),
  VIEWER_QUERY_KEY: ["viewer"],
}));

vi.mock("@/hooks/useCapabilities", () => ({
  useCapabilities: () => ({
    data: { databaseEnabled: true },
    isLoading: false,
  }),
}));

// Mock tanstack-router navigate (used inside the component)
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: actual.createFileRoute,
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@/services/db/approvalService", () => ({
  listApprovals: vi
    .fn()
    .mockResolvedValue([PENDING_ROW, APPROVED_ROW, CHANGES_ROW]),
  approveApproval: mockApprove,
  requestChangesApproval: mockRequestChanges,
}));

const ApprovalsPage = Route.options.component as () => React.ReactElement;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Approvals page", () => {
  it("renders the page heading", () => {
    renderWithProviders(<ApprovalsPage />);
    expect(
      screen.getByRole("heading", { name: /approvals/i }),
    ).toBeInTheDocument();
  });

  it("shows a pending count badge when there are pending rows", async () => {
    renderWithProviders(<ApprovalsPage />);
    // The amber badge showing "1 pending"
    await waitFor(() =>
      expect(screen.getByText(/1 pending/i)).toBeInTheDocument(),
    );
  });

  it("renders the 'Pending review' section", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() =>
      expect(screen.getByText(/pending review/i)).toBeInTheDocument(),
    );
  });

  it("renders the 'Resolved' section", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() =>
      expect(screen.getByText(/^resolved$/i)).toBeInTheDocument(),
    );
  });

  it("shows customer name and reference code for the pending row", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Wells Fargo Bank")).toBeInTheDocument();
      expect(screen.getByText("IL-20260305-WFH")).toBeInTheDocument();
    });
  });

  it("shows quote number links for all rows", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Q-00002")).toBeInTheDocument();
      expect(screen.getByText("Q-00003")).toBeInTheDocument();
    });
  });

  it("shows flaggedBy and note for the pending row", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Rachel Okonkwo")).toBeInTheDocument();
      expect(
        screen.getByText(/bank legal requires updated COI/i),
      ).toBeInTheDocument();
    });
  });

  it("renders Approve and Request changes buttons for the pending row only", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      const approveBtns = screen.getAllByRole("button", { name: /approve/i });
      const changesBtns = screen.getAllByRole("button", {
        name: /request changes/i,
      });
      // Only 1 pending row → exactly 1 of each action button
      expect(approveBtns).toHaveLength(1);
      expect(changesBtns).toHaveLength(1);
    });
  });

  it("shows a 'Pending' status pill for the pending row", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Pending")).toBeInTheDocument();
    });
  });

  it("shows an 'Approved' status pill for the approved row", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Approved")).toBeInTheDocument();
    });
  });

  it("shows a 'Changes requested' status pill for the changes row", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Changes requested")).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

describe("Approvals page — empty state", () => {
  it("shows the empty state when there are no approvals", async () => {
    const { listApprovals } = await import("@/services/db/approvalService");
    vi.mocked(listApprovals).mockResolvedValueOnce([]);

    renderWithProviders(<ApprovalsPage />);
    await waitFor(() =>
      expect(screen.getByText(/no approvals yet/i)).toBeInTheDocument(),
    );
  });
});

/**
 * Approving is no longer a role.
 *
 * The buttons used to be gated on a `quotes.approve` permission and hidden
 * behind an "Awaiting an approver" note. With one access level — signed-in
 * workspace member — every viewer of this page can act on a flagged quote,
 * and this pins that so the gate can't creep back in.
 */
describe("Approvals page — every workspace member can act", () => {
  it("offers the actions on a pending row, with no read-only notice", async () => {
    renderWithProviders(<ApprovalsPage />);
    await waitFor(() => {
      expect(screen.getByText("Pending")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /^approve$/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /request changes/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText("View only")).not.toBeInTheDocument();
    expect(screen.queryByText("Awaiting an approver")).not.toBeInTheDocument();
  });
});
