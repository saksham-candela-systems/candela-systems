/**
 * The ONE Lumen chat UI: every surface renders `LumenChatPanel`, research's
 * sources and action cards are structured (not parsed from prose), the
 * panel never re-saves an externally owned conversation, and a failed
 * completion write is reported instead of falling through to ordinary chat.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const svc = vi.hoisted(() => ({
  load: vi.fn(
    async () =>
      [] as { id: number; role: "user" | "assistant"; content: string }[],
  ),
  save: vi.fn(async () => undefined),
}));
vi.mock("@/services/db/lumenChatService", () => ({
  loadChatHistory: svc.load,
  saveChatMessages: svc.save,
  clearChatHistory: vi.fn(async () => undefined),
}));

const { LumenChatPanel } = await import("@/components/lumen/chat-panel");
type Adapter = Parameters<typeof LumenChatPanel>[0]["adapter"];

const base = {
  subtitle: "Test",
  starters: [],
  insights: [],
  canEdit: true,
  showInsights: false,
};

describe("shared Lumen chat panel", () => {
  it("renders an externally owned conversation with structured sources and actions, without saving it", () => {
    const pick = vi.fn();
    const send = vi.fn();
    const adapter: Adapter = {
      ...base,
      surface: "research",
      conversation: {
        messages: [
          { id: 1, role: "user", content: "compare kits" },
          {
            id: 2,
            role: "assistant",
            content: "Here is a comparison.",
            sources: [{ title: "DLC list", url: "https://example.org/dlc" }],
            actions: [
              {
                id: "p1",
                kind: "choice",
                label: "Acme HQ",
                description: "Acme · Q-00001",
                run: pick,
              },
            ],
          },
        ],
        loading: false,
        sending: false,
        input: "hello",
        setInput: () => undefined,
        send,
      },
    };
    render(<LumenChatPanel adapter={adapter} title="" />);
    expect(
      screen.getByText("DLC list").closest("a")?.getAttribute("href"),
    ).toBe("https://example.org/dlc");
    fireEvent.click(screen.getByText("Acme HQ"));
    expect(pick).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Send"));
    expect(send).toHaveBeenCalledWith("hello");
    expect(svc.load).not.toHaveBeenCalled();
    expect(svc.save).not.toHaveBeenCalled();
  });

  it("every Lumen composer keeps a pasted spreadsheet table's rows and columns", () => {
    const setInput = vi.fn();
    const adapter: Adapter = {
      ...base,
      surface: "research",
      conversation: {
        messages: [],
        loading: false,
        sending: false,
        input: "",
        setInput,
        send: vi.fn(),
      },
    };
    render(<LumenChatPanel adapter={adapter} title="" />);
    fireEvent.paste(screen.getByLabelText("Message Lumen"), {
      clipboardData: {
        getData: (t: string) =>
          t === "text/plain"
            ? 'Existing Fixture,Qty,Material/Fixture\n"Troffer, 2x4",10,"$1,000"\nExit,,$5'
            : "",
      },
    });
    expect(setInput).toHaveBeenCalledWith(
      [
        "| Existing Fixture | Qty | Material/Fixture |",
        "| --- | --- | --- |",
        "| Troffer, 2x4 | 10 | $1,000 |",
        "| Exit |  | $5 |",
      ].join("\n"),
    );
  });

  it("a failed completion write is shown and never falls through to ask()", async () => {
    const ask = vi.fn(async () => ({
      type: "answer" as const,
      text: "ordinary",
    }));
    const adapter: Adapter = {
      ...base,
      surface: "sheet",
      historyKey: { surface: "sheet", draftId: 7 },
      intercept: async () => {
        throw new Error("The draft couldn't be saved.");
      },
      ask,
      stage: async () => undefined,
    };
    render(<LumenChatPanel adapter={adapter} title="ABC" />);
    await waitFor(() => expect(svc.load).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("Message Lumen"), {
      target: { value: "40" },
    });
    fireEvent.click(screen.getByLabelText("Send"));
    expect(
      await screen.findByText(
        /I couldn't save that: The draft couldn't be saved\./,
      ),
    ).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
  });

  it("a clear completion answer is used instead of a model call, and saved to the form's history", async () => {
    svc.save.mockClear();
    const ask = vi.fn();
    const adapter: Adapter = {
      ...base,
      surface: "sheet",
      historyKey: { surface: "sheet", draftId: 9 },
      intercept: async () => "Updated the project address: **9 Elm St**.",
      ask,
      stage: async () => undefined,
    };
    render(<LumenChatPanel adapter={adapter} title="ABC" />);
    fireEvent.change(screen.getByLabelText("Message Lumen"), {
      target: { value: "9 Elm St" },
    });
    fireEvent.click(screen.getByLabelText("Send"));
    expect(await screen.findByText(/Updated the project address/)).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
    await waitFor(() => expect(svc.save).toHaveBeenCalled());
  });
});

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("every Lumen surface uses the shared panel", () => {
  it.each([
    "src/components/lumen/dashboard-chat.tsx",
    "src/routes/_protected/lumen.$projectId.tsx",
    "src/routes/_protected/new-quote.tsx",
    "src/routes/_protected/quote.$projectId.tsx",
  ])("%s renders LumenChatPanel and no private chat markup", (file) => {
    const src = read(file);
    expect(src).toMatch(/<LumenChatPanel\b/);
    if (!file.includes("new-quote") && !file.includes("quote.$projectId"))
      expect(src).not.toMatch(/ChatMarkdown/);
  });
});

describe("dashboard: no Quick Quote launcher or drafts card", () => {
  const index = read("src/routes/_protected/index.tsx");
  it("removes the Quick Quote button and Lumen → Quick Quote handoff", () => {
    expect(index).not.toMatch(/>\s*Quick Quote\s*</);
    expect(index).not.toMatch(
      /onQuickQuote|QuickQuoteSwitchDialog|startQuickQuoteFromLumen/,
    );
    expect(index).toMatch(/New Project/);
  });
  it("no longer shows the Quick Quote drafts card", () => {
    expect(index).not.toMatch(/QuickQuoteDraftsCard|QuickQuoteDialog/);
  });
  it("sends confirmed requests to the populated New Project form with Lumen open", () => {
    const chat = read("src/components/lumen/dashboard-chat.tsx");
    expect(chat).toMatch(/to: "\/new-quote"/);
    expect(chat).toMatch(/lumen: "1"/);
    expect(read("src/routes/_protected/new-quote.tsx")).toMatch(
      /lumen: z\.enum\(\["1"\]\)/,
    );
  });
});
