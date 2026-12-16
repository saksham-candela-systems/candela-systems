import { describe, expect, it } from "vitest";
import { displayAssistantText } from "@/lib/chatText";

/** A bubble must never print something that still looks like machinery. */
const looksLikeJson = (s: string) =>
  s.trimStart().startsWith("{") || /"type"\s*:\s*"/.test(s);

describe("displayAssistantText — what a chat bubble prints", () => {
  it("leaves ordinary prose untouched", () => {
    const prose = "There are 3 fixture rows, priced at **$200** each.";
    expect(displayAssistantText(prose)).toBe(prose);
  });

  it("unwraps a complete answer envelope", () => {
    expect(displayAssistantText('{"type":"answer","text":"All set."}')).toBe(
      "All set.",
    );
  });

  it("rescues a transcript saved with a truncated envelope", () => {
    // The exact string reported on screen.
    const saved = '{"type":"answer","text":"There a';
    const out = displayAssistantText(saved);
    expect(out).toBe("There a");
    expect(looksLikeJson(out)).toBe(false);
  });

  it("never prints an envelope, whatever shape it was cut at", () => {
    const cases = [
      '{"type":"answer","text":"There are 3 fixture rows on this',
      '{"type":"proposal","summary":"Relabel row 1","ops":[{"type":"upda',
      '{"type":"proposal","ops":[{"type":"remove_line","lineIt',
      '{"type":"answer","text":"',
      "{",
    ];
    for (const raw of cases) {
      const out = displayAssistantText(raw);
      expect(looksLikeJson(out), `leaked for: ${raw}`).toBe(false);
      expect(out.trim().length).toBeGreaterThan(0);
    }
  });

  it("keeps prose that merely mentions a brace", () => {
    const prose = 'Use {"qty": 10} as the format.';
    expect(displayAssistantText(prose)).toBe(prose);
  });

  it("unwraps an envelope the model wrapped in a ```json fence", () => {
    const fenced = '```json\n{"type":"answer","text":"All set."}\n```';
    const out = displayAssistantText(fenced);
    expect(out).toBe("All set.");
    expect(out.includes("```")).toBe(false);
    expect(looksLikeJson(out)).toBe(false);
  });

  it("unwraps a fenced envelope that was never closed", () => {
    const out = displayAssistantText('```json\n{"type":"answer","text":"The');
    expect(out.startsWith("The")).toBe(true);
    expect(out.includes("```")).toBe(false);
  });

  it("keeps the whole answer when the model leaves a quote unescaped", () => {
    // The reported reply: an inner quote around a line description that the
    // model never escaped, so nothing parses.
    const saved =
      '{"type":"answer","text":"The **1.15** is the markup factor.\\n\\nLine id=254 shows "Material Deduction (15% reduction)". That is already applied."}';
    const out = displayAssistantText(saved);
    expect(looksLikeJson(out)).toBe(false);
    // Not cut off at the stray quote…
    expect(out).toContain("Material Deduction (15% reduction)");
    // …and carried through to the end of the sentence.
    expect(out.endsWith("That is already applied.")).toBe(true);
    // Escapes decoded, so Markdown sees real paragraphs.
    expect(out).toContain("\n\n");
    expect(out).not.toContain("\\n");
  });

  it("still stops at the right field when the envelope has more keys", () => {
    const saved =
      '{"type":"answer","text":"Just this.","debug":"not this","x":1';
    expect(displayAssistantText(saved)).toBe("Just this.");
  });

  it("leaves a genuine code block in a real answer alone", () => {
    const prose = "Here is the shape:\n\n```json\n{ }\n```";
    expect(displayAssistantText(prose)).toBe(prose);
  });
});
