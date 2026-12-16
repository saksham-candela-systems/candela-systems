import { describe, expect, it } from "vitest";
import {
  chunkText,
  contentProblem,
  lumenFileError,
} from "@/lib/lumenDraftFiles";
import { classifyQuoteIntent } from "@/lib/quoteIntent";
import { parseIntentReply } from "@/services/ai/quoteIntentAi";

describe("quote-creation intent from dashboard Lumen", () => {
  it.each([
    "Make a quote for ABC Warehouse.",
    "Prepare an estimate from these notes.",
    "Price this warehouse retrofit.",
    "Turn this into a proposal.",
    "Can you quote 100 troffers for Acme?",
  ])("creates for %s", (m) => {
    expect(classifyQuoteIntent(m).kind).toBe("create");
  });

  it.each([
    "Don't create a quote yet.",
    "How do I prepare a quote?",
    "Explain this quote.",
    "Change the labor on Q-00012.",
    "If I wanted to make a quote, what would I need?",
    "Create a quote for ABC. Actually, don't make it yet.",
    "What should I consider when comparing LED retrofit options?",
  ])("never creates for %s", (m) => {
    expect(classifyQuoteIntent(m).kind).not.toBe("create");
  });

  it("documents with an instruction to use them go to the validated AI fallback", () => {
    expect(
      classifyQuoteIntent(
        "Use the attached supplier prices and handwritten counts.",
      ).kind,
    ).toBe("ambiguous");
  });

  it("the AI fallback only ever yields a schema-valid intent", () => {
    expect(parseIntentReply('{"intent":"create_quote"}')).toBe("create_quote");
    expect(parseIntentReply('Sure! {"intent":"existing_quote"}')).toBe(
      "existing_quote",
    );
    expect(parseIntentReply('{"intent":"create_quote","extra":1}')).toBe(
      "uncertain",
    );
    expect(parseIntentReply('{"intent":"delete_everything"}')).toBe(
      "uncertain",
    );
    expect(parseIntentReply("create it")).toBe("uncertain");
  });
});

describe("supported files are published and enforced", () => {
  it("names the reason a file is refused", () => {
    expect(lumenFileError("notes.doc", 10)).toMatch(/\.docx or PDF/);
    expect(lumenFileError("thing.zip", 10)).toMatch(
      /isn't a supported file type/,
    );
    expect(lumenFileError("big.pdf", 11 * 1024 * 1024)).toMatch(
      /limit is 10 MB/,
    );
    expect(lumenFileError("ok.xlsx", 2000)).toBeNull();
    expect(lumenFileError("mail.msg", 2000)).toBeNull();
  });

  it("spots renamed, corrupted and password-protected documents", () => {
    const enc = new TextEncoder();
    expect(contentProblem("a.pdf", enc.encode("hello"))).toMatch(
      /doesn't look like a PDF/,
    );
    expect(
      contentProblem("a.pdf", enc.encode("%PDF-1.7 /Encrypt 5 0 R")),
    ).toMatch(/password-protected/);
    expect(contentProblem("a.pdf", enc.encode("%PDF-1.7 ok"))).toBeNull();
    const ole = new Uint8Array([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0,
    ]);
    expect(contentProblem("a.xlsx", ole)).toMatch(/password-protected/);
    expect(contentProblem("a.docx", enc.encode("garbage"))).toMatch(/damaged/);
    expect(contentProblem("a.csv", new Uint8Array([65, 0, 66]))).toMatch(
      /isn't plain text/,
    );
  });

  it("chunks long text and reports what didn't fit instead of dropping it silently", () => {
    const line = `${"x".repeat(99)}\n`;
    const text = line.repeat(60);
    const { chunks, omittedChars } = chunkText(text, 1000, 3);
    expect(chunks).toHaveLength(3);
    expect(chunks.join("\n").length + omittedChars).toBeGreaterThanOrEqual(
      text.length - 3,
    );
    expect(omittedChars).toBeGreaterThan(0);
    expect(chunkText("short").omittedChars).toBe(0);
  });
});
