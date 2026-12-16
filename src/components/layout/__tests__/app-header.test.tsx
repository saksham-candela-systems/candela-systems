import { describe, expect, it, vi, beforeEach, type Mock } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/server/auth", () => ({ getAuthState: vi.fn() }));
// SidebarTrigger pulls the sidebar context (provider/matchMedia); stub it out so
// the header renders standalone.
vi.mock("@/components/ui/sidebar", () => ({ SidebarTrigger: () => null }));
// The header also has a search box that navigates on Enter; it isn't under
// test here, so `useNavigate` just needs to exist.
vi.mock("@tanstack/react-router", () => ({
  useRouterState: vi.fn(),
  useNavigate: () => vi.fn(),
}));

import { useRouterState } from "@tanstack/react-router";
import { AppHeader } from "@/components/layout/app-header";

function setPath(pathname: string) {
  (useRouterState as Mock).mockReturnValue({ location: { pathname } });
}

beforeEach(() => vi.clearAllMocks());

describe("AppHeader", () => {
  it("shows the matching route title as the breadcrumb", () => {
    setPath("/");
    render(<AppHeader />);
    expect(screen.getByText("Projects")).toBeInTheDocument();
  });

  it("falls back to 'Page' for an unknown path", () => {
    setPath("/something-else");
    render(<AppHeader />);
    expect(screen.getByText("Page")).toBeInTheDocument();
  });
});
