import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";

/**
 * The page reads its `?q=` search param and navigates, both of which need a
 * live router. This suite renders the page component on its own, so the two
 * router touch-points are stubbed: `createFileRoute` hands back a route whose
 * `useSearch()` is a plain function instead of one bound to a router store.
 */
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => (options: Record<string, unknown>) => ({
      options,
      useSearch: () => ({ q: undefined }),
    }),
    useNavigate: () => vi.fn(),
  };
});

// Stub server functions and context-dependent hooks for isolated rendering.
vi.mock("@/services/db/dashboardService", () => ({
  getDashboardStats: vi.fn().mockResolvedValue({
    projects: [],
    recentFiles: [],
    stats: {
      open: 0,
      inProgress: 0,
      awaitingApproval: 0,
      sent: 0,
      total: 0,
      pipeline: 0,
      pendingApprovals: 0,
      auditFiles: 0,
      depositPct: 30,
    },
  }),
}));
vi.mock("@/hooks/useCapabilities", () => ({
  useCapabilities: () => ({
    data: { databaseEnabled: false },
    isLoading: false,
  }),
}));
vi.mock("@/hooks/useAuth", () => ({
  useGetUser: () => ({ data: undefined }),
}));

// Imported after the mock above so the route picks up the stubbed factory.
const { Route } = await import("@/routes/_protected/index");
const ProjectsPage = Route.options.component as () => React.ReactElement;

describe("Projects dashboard", () => {
  it("renders a time-of-day greeting as the page heading", () => {
    renderWithProviders(<ProjectsPage />);
    expect(
      screen.getByRole("heading", {
        name: /good (morning|afternoon|evening)/i,
      }),
    ).toBeInTheDocument();
  });

  it("renders the New Project button", () => {
    renderWithProviders(<ProjectsPage />);
    // Two of them with no projects yet: the page header and the empty state.
    expect(
      screen.getAllByRole("button", { name: /new project/i }).length,
    ).toBeGreaterThan(0);
  });

  it("renders the filter pills", () => {
    renderWithProviders(<ProjectsPage />);
    expect(screen.getByRole("button", { name: /^all$/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /turnkey/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /labor-only/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /needs action/i }),
    ).toBeInTheDocument();
  });
});
