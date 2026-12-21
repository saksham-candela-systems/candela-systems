// @vitest-environment node
/**
 * The document reader's spreadsheet path no longer truncates: a large
 * workbook is read in bounded parts (cell refs + formulas kept) and every
 * part reports coverage. Model calls are faked; no network.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

const prompts: string[] = [];
vi.mock("@/server/httpLog", () => ({
  createAnthropicClient: async () => ({
    messages: {
      create: async (req: {
        messages: { content: { type: string; text?: string }[] }[];
      }) => {
        const text = req.messages[0].content
          .map((c) => c.text ?? "")
          .join("\n");
        prompts.push(text);
        const last =
          /A(\d+)="LED type \d+"\s*\|[^\n]*$/m.exec(text)?.[1] ?? "?";
        return {
          stop_reason: "end_turn",
          usage: { output_tokens: 10 },
          content: [
            {
              type: "text",
              text: JSON.stringify({
                customer: "ACME",
                fixtures: [{ existing: `through row ${last}`, qty: 1 }],
                notes: null,
                questions: [],
              }),
            },
          ],
        };
      },
    },
  }),
}));
// Parallel part reads bypass the client mock in vitest; run them in order here.
vi.mock("@/lib/concurrency", () => ({
  mapLimit: async <T, R>(
    items: T[],
    _l: number,
    fn: (x: T, i: number) => Promise<R>,
  ) => {
    const out: R[] = [];
    for (let i = 0; i < items.length; i++) out.push(await fn(items[i], i));
    return out;
  },
}));
vi.mock("@/services/ai/promptLoader", () => ({
  loadPrompt: async () => ({
    model: "test-model",
    maxTokens: 1000,
    content: "sys",
  }),
}));

const prevKey = process.env.AIS_ANTHROPIC_API_KEY;
process.env.AIS_ANTHROPIC_API_KEY = "test-key";
afterAll(() => {
  process.env.AIS_ANTHROPIC_API_KEY = prevKey;
});

describe("staged spreadsheet reading", () => {
  it("reads every part of a large workbook and reports per-part coverage", async () => {
    const rows = [["Description", "Qty", "Each", "Total"]];
    for (let i = 2; i <= 9000; i++) rows.push([`LED type ${i}`, "2", "45", ""]);
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws.D2 = { t: "n", v: 90, f: "B2*C2" };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Audit");
    const base64 = Buffer.from(
      XLSX.write(wb, { type: "buffer", bookType: "xlsx" }),
    ).toString("base64");
    const { parseAuditFileCore } = await import("../auditParser");
    const r = await parseAuditFileCore({
      base64,
      filename: "big.xlsx",
      mimeType: "x",
    });
    expect(prompts.length).toBeGreaterThan(1);
    expect(prompts[0]).toContain("D2=90 (=B2*C2)");
    expect(prompts.some((p) => p.includes('A9000="LED type 9000"'))).toBe(true);
    expect(r.coverage?.length).toBe(prompts.length);
    expect(r.isDemo).toBe(false);
    expect(r.coverage?.every((c) => c.status === "read")).toBe(true);
    expect(r.notes).toMatch(/Read in \d+ parts/);
    expect(r.fixtures.length).toBe(r.coverage?.length);
  });
});
