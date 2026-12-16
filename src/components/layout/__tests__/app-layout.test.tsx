import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// Isolate the layout shell: stub the sidebar provider chrome and the two child
// regions so we only assert AppLayout wires header + sidebar + children.
vi.mock("@/components/ui/sidebar", () => ({
  SidebarProvider: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SidebarInset: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/components/layout/app-sidebar", () => ({
  AppSidebar: () => <nav>Sidebar region</nav>,
}));
vi.mock("@/components/layout/app-header", () => ({
  AppHeader: () => <header>Header region</header>,
}));
// The shell also mounts the document-analysis queue runner. That needs a query
// client and polls the server; it has its own tests, and this one is about
// wiring the three regions together.
vi.mock("@/hooks/useAnalysisQueue", () => ({
  useAnalysisQueueRunner: () => {},
}));

import { AppLayout } from "@/components/layout/app-layout";

describe("AppLayout", () => {
  it("renders the header, sidebar and its children", () => {
    render(
      <AppLayout>
        <p>Page content</p>
      </AppLayout>,
    );

    expect(screen.getByText("Header region")).toBeInTheDocument();
    expect(screen.getByText("Sidebar region")).toBeInTheDocument();
    expect(screen.getByText("Page content")).toBeInTheDocument();
  });
});
