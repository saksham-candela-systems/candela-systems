/**
 * src/components/settings/__tests__/demo-seed-card.test.tsx
 *
 * The card is now always there — there is no environment flag left to hide
 * it — so what is worth testing is the choosing.
 *
 * Three claims: every piece the fixtures define is offered, the pieces that
 * cannot exist without a project are unpickable when the projects are not
 * being created, and whatever was left ticked is exactly what gets sent to
 * the server. The last one is the only thing standing between "I unticked
 * chat" and twelve transcripts appearing anyway.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import { DEMO_COUNTS, DEMO_SEED_PART_OPTIONS } from "@/lib/demoWorkspace";

const state = vi.hoisted(() => ({
  status: null as unknown,
  caps: { databaseEnabled: true } as { databaseEnabled: boolean } | undefined,
  seed: null as ReturnType<typeof vi.fn> | null,
}));

vi.mock("@/hooks/useCapabilities", () => ({
  useCapabilities: () => ({ data: state.caps, isLoading: false }),
}));

vi.mock("@/services/db/demoSeedService", () => ({
  getDemoStatus: async () => state.status,
  seedDemoWorkspace: (...args: unknown[]) => state.seed?.(...args),
  removeDemoData: vi.fn(),
}));

const { DemoSeedCard } = await import("@/components/settings/demo-seed-card");

const EMPTY_STATUS = {
  seeded: false,
  seededAt: null,
  projectCount: 0,
  draftCount: 0,
  demoProjectCount: 0,
  demoDraftCount: 0,
  willCreate: DEMO_COUNTS,
  canAdd: true,
};

beforeEach(() => {
  state.status = EMPTY_STATUS;
  state.caps = { databaseEnabled: true };
  state.seed = vi.fn(async () => ({
    runId: 1,
    projectIds: [],
    draftIds: [],
    created: {
      projects: 0,
      drafts: 0,
      approvals: 0,
      snapshots: 0,
      chatMessages: 0,
      auditEntries: 0,
    },
  }));
});

/** Opens the dialog and hands back the user-event instance. */
async function openDialog() {
  const user = userEvent.setup();
  renderWithProviders(<DemoSeedCard />);
  const button = await screen.findByRole("button", { name: /seed demo data/i });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  await screen.findByText(/what should we put in/i);
  return user;
}

/**
 * Base UI renders the checkbox as a span, so `toBeDisabled` — which only
 * knows about form elements — would pass on anything.
 */
function expectBlocked(box: HTMLElement) {
  expect(box).toHaveAttribute("aria-disabled", "true");
}

/** The selection the card sent to the server on the last press. */
function lastSelection() {
  const call = state.seed?.mock.calls.at(-1)?.[0] as {
    data: { mode: string; parts: Record<string, boolean> };
  };
  return call.data;
}

describe("the card itself", () => {
  it("is there, with no flag to switch it on", async () => {
    renderWithProviders(<DemoSeedCard />);
    expect(await screen.findByText("Demo data")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: /seed demo data/i });
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("renders nothing without a database", async () => {
    state.caps = { databaseEnabled: false };
    const { container } = renderWithProviders(<DemoSeedCard />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("offers removal only once something has been seeded", async () => {
    renderWithProviders(<DemoSeedCard />);
    await screen.findByText("Demo data");
    expect(
      screen.queryByRole("button", { name: /remove demo data/i }),
    ).toBeNull();
  });
});

describe("pressing the button shows what can be seeded", () => {
  it("lists every piece the fixtures define", async () => {
    await openDialog();
    for (const option of DEMO_SEED_PART_OPTIONS) {
      expect(
        screen.getByRole("checkbox", { name: option.label }),
      ).toBeInTheDocument();
    }
  });

  it("starts with everything ticked and the reset untouched", async () => {
    await openDialog();
    for (const option of DEMO_SEED_PART_OPTIONS) {
      expect(
        screen.getByRole("checkbox", { name: option.label }),
      ).toBeChecked();
    }
    expect(
      screen.getByRole("checkbox", { name: /clear the workspace first/i }),
    ).not.toBeChecked();
  });

  it("sends only what was left ticked", async () => {
    const user = await openDialog();

    await user.click(
      screen.getByRole("checkbox", { name: "Lumen conversations" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: "Company details and rates" }),
    );
    await user.click(screen.getByRole("button", { name: /^seed demo data$/i }));

    await waitFor(() => expect(state.seed).toHaveBeenCalled());
    const { mode, parts } = lastSelection();
    expect(mode).toBe("add");
    expect(parts.chats).toBe(false);
    expect(parts.settings).toBe(false);
    expect(parts.projects).toBe(true);
    expect(parts.approvals).toBe(true);
  });

  it("greys out the pieces that need a project when projects are unticked", async () => {
    const user = await openDialog();

    await user.click(
      screen.getByRole("checkbox", { name: "Projects and quotes" }),
    );

    for (const option of DEMO_SEED_PART_OPTIONS.filter(
      (o) => o.needsProjects,
    )) {
      const box = screen.getByRole("checkbox", { name: option.label });
      expectBlocked(box);
      expect(box).not.toBeChecked();
    }
    // Drafts stand on their own and stay available.
    expect(
      screen.getByRole("checkbox", { name: "Unfinished drafts" }),
    ).not.toHaveAttribute("aria-disabled", "true");
  });

  it("refuses to run with nothing ticked", async () => {
    const user = await openDialog();

    for (const option of DEMO_SEED_PART_OPTIONS) {
      const box = screen.getByRole("checkbox", { name: option.label });
      if (
        box.getAttribute("aria-disabled") !== "true" &&
        box.getAttribute("aria-checked") === "true"
      ) {
        await user.click(box);
      }
    }

    expect(
      screen.getByRole("button", { name: /^seed demo data$/i }),
    ).toBeDisabled();
  });
});

describe("clearing the workspace first", () => {
  beforeEach(() => {
    state.status = { ...EMPTY_STATUS, projectCount: 4, canAdd: false };
  });

  it("is what unlocks the projects when the workspace is not empty", async () => {
    const user = await openDialog();

    expectBlocked(
      screen.getByRole("checkbox", { name: "Projects and quotes" }),
    );
    expect(screen.getByText(/already has projects in it/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole("checkbox", { name: "Clear the workspace first" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Projects and quotes" }),
    ).not.toHaveAttribute("aria-disabled", "true");
  });

  it("still makes you type DEMO, and then replaces", async () => {
    const user = await openDialog();
    await user.click(
      screen.getByRole("checkbox", { name: "Clear the workspace first" }),
    );

    const button = screen.getByRole("button", { name: /reset and seed/i });
    expect(button).toBeDisabled();

    await user.type(screen.getByPlaceholderText("DEMO"), "DEMO");
    expect(button).toBeEnabled();

    await user.click(button);
    await waitFor(() => expect(state.seed).toHaveBeenCalled());
    expect(lastSelection().mode).toBe("replace");
  });
});
