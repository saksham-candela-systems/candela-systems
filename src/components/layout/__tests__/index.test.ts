import { describe, expect, it, vi } from "vitest";

// The barrel re-exports app-sidebar, which imports `@/server/auth` (server env).
// Stub it so importing the barrel doesn't pull server-only env into the test.
vi.mock("@/server/auth", () => ({ getAuthState: vi.fn() }));

import * as layout from "@/components/layout";

describe("layout barrel", () => {
  it("exposes the Projects route pointing at /", () => {
    expect(
      layout.routes.some((r) => r.title === "Projects" && r.url === "/"),
    ).toBe(true);
  });

  it("re-exports the layout components", () => {
    expect(layout.AppLayout).toBeTypeOf("function");
    expect(layout.AppSidebar).toBeTypeOf("function");
    expect(layout.AppHeader).toBeTypeOf("function");
  });
});
