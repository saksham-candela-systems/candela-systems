/**
 * src/components/layout/__tests__/app-sidebar.test.tsx
 *
 * The sidebar renders, and the Manager View entry obeys the workspace
 * switch.
 *
 * The switch is read through `canSeeManagerView`, so the three states worth
 * pinning are the three the gate distinguishes: on, off, and **not answered
 * yet**. That last one is the reason the entry is bound to the query's data
 * rather than to a default — an item that appears on first paint and then
 * vanishes a moment later reads as a bug, and on this page it would also be
 * an invitation to click something the route is about to refuse.
 */

import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderWithProviders } from "@/test/renderWithProviders";
import { screen, waitFor } from "@testing-library/react";
import type { PricingSettings } from "@/server/db/schema";

/** Swapped per test, before the render. */
const settings = vi.hoisted(() => ({
  load: null as null | (() => Promise<unknown>),
}));

// getAuthState reads server env — stub it (the component calls it via useQuery).
vi.mock("@/server/auth", () => ({
  getAuthState: vi.fn().mockResolvedValue({ authEnabled: true }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: () => ({ location: { pathname: "/" } }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("@/hooks/useViewer", () => ({
  useViewer: () => ({ data: { name: "Dana Reyes", email: "d@example.com" } }),
}));
vi.mock("@/services/viewerService", () => ({ signOut: vi.fn() }));
vi.mock("@/hooks/useCapabilities", () => ({
  useCapabilities: () => ({ data: { databaseEnabled: true } }),
}));
vi.mock("@/services/db/promptConfigService", () => ({
  checkPromptAdminAccess: async () => ({ allowed: false }),
}));
vi.mock("@/services/db/pricingService", () => ({
  getPricingSettings: () =>
    settings.load ? settings.load() : Promise.resolve(null),
}));

// The sidebar/menu primitives need provider context; replace them with simple
// <div> passthroughs so each label keeps its own element (queryable by text).
async function divPassthroughs(names: string[]) {
  const React = await import("react");
  const pass =
    () =>
    ({ children }: { children?: ReactNode }) =>
      React.createElement("div", null, children);
  return Object.fromEntries(names.map((n) => [n, pass()]));
}

vi.mock("@/components/ui/sidebar", async () => ({
  ...(await divPassthroughs([
    "Sidebar",
    "SidebarContent",
    "SidebarFooter",
    "SidebarGroup",
    "SidebarGroupContent",
    "SidebarGroupLabel",
    "SidebarHeader",
    "SidebarMenu",
    "SidebarMenuButton",
    "SidebarMenuItem",
  ])),
  useSidebar: () => ({ open: true }),
}));
vi.mock("@/components/ui/dropdown-menu", async () =>
  divPassthroughs([
    "DropdownMenu",
    "DropdownMenuContent",
    "DropdownMenuItem",
    "DropdownMenuTrigger",
  ]),
);
vi.mock("@/components/ui/avatar", async () =>
  divPassthroughs(["Avatar", "AvatarFallback"]),
);

import { AppSidebar } from "@/components/layout/app-sidebar";

/** Only the columns the gate reads; the rest of the row is irrelevant here. */
function row(managerViewEnabled: boolean): PricingSettings {
  return { managerViewEnabled } as PricingSettings;
}

describe("AppSidebar", () => {
  it("renders the app branding, navigation and sign-out action", () => {
    settings.load = async () => row(true);
    renderWithProviders(<AppSidebar />);

    expect(screen.getByText("Navigation")).toBeInTheDocument();
    expect(screen.getByText("Projects")).toBeInTheDocument();
    // Sign-out is an icon-only button; verify via aria-label
    expect(
      screen.getByRole("button", { name: /sign out/i }),
    ).toBeInTheDocument();
  });

  it("shows Manager View when the workspace has it switched on", async () => {
    settings.load = async () => row(true);
    renderWithProviders(<AppSidebar />);

    expect(await screen.findByText("Manager View")).toBeInTheDocument();
  });

  it("hides Manager View when the workspace has it switched off", async () => {
    settings.load = async () => row(false);
    renderWithProviders(<AppSidebar />);

    // Wait for a sibling entry that never moves, so this is a real assertion
    // about the settled sidebar rather than one about an unfinished render.
    expect(await screen.findByText("Drafts")).toBeInTheDocument();
    expect(screen.queryByText("Manager View")).not.toBeInTheDocument();
  });

  it("does not show Manager View while the settings are still loading", async () => {
    // Never resolves: the workspace has not answered yet.
    settings.load = () => new Promise<never>(() => {});
    renderWithProviders(<AppSidebar />);

    expect(screen.getByText("Projects")).toBeInTheDocument();
    expect(screen.queryByText("Manager View")).not.toBeInTheDocument();

    // And it stays absent — it must not appear and then be taken away.
    await waitFor(() =>
      expect(screen.queryByText("Manager View")).not.toBeInTheDocument(),
    );
  });

  it("hides Manager View when the settings can't be read at all", async () => {
    settings.load = async () => {
      throw new Error("no database");
    };
    renderWithProviders(<AppSidebar />);

    expect(await screen.findByText("Drafts")).toBeInTheDocument();
    expect(screen.queryByText("Manager View")).not.toBeInTheDocument();
  });
});
