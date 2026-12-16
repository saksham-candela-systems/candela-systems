import { describe, expect, it } from "vitest";
import {
  groupTextBlocks,
  isPlainParagraph,
  layoutTextBlocks,
  parseTextBlocks,
} from "@/lib/scopeText";

describe("parseTextBlocks", () => {
  it("returns nothing for empty input", () => {
    expect(parseTextBlocks("")).toEqual([]);
    expect(parseTextBlocks(null)).toEqual([]);
    expect(parseTextBlocks(undefined)).toEqual([]);
  });

  it("keeps a single paragraph as one block", () => {
    const blocks = parseTextBlocks("Candela Systems proposes to furnish…");
    expect(blocks).toEqual([
      { kind: "paragraph", text: "Candela Systems proposes to furnish…" },
    ]);
    expect(isPlainParagraph(blocks)).toBe(true);
  });

  it("reads the customer's bulleted scope as bullets", () => {
    const blocks = parseTextBlocks(
      [
        "Scope Below:",
        "- Install dimmable LED ballast bypass lamps in (212) classroom fixtures",
        "- Install LED ballast bypass lamps in (64) strip fixtures",
        "- Install (19) dimming toggle switches",
      ].join("\n"),
    );
    expect(blocks.map((b) => b.kind)).toEqual([
      "paragraph",
      "bullet",
      "bullet",
      "bullet",
    ]);
    expect(blocks[1].text).toBe(
      "Install dimmable LED ballast bypass lamps in (212) classroom fixtures",
    );
  });

  it("strips every marker a paste can produce", () => {
    const blocks = parseTextBlocks("- dash\n– en dash\n* star\n• dot");
    expect(blocks).toEqual([
      { kind: "bullet", text: "dash" },
      { kind: "bullet", text: "en dash" },
      { kind: "bullet", text: "star" },
      { kind: "bullet", text: "dot" },
    ]);
  });

  it("needs a space after the marker, so a hyphenated word is not a bullet", () => {
    expect(parseTextBlocks("-40W retrofit")).toEqual([
      { kind: "paragraph", text: "-40W retrofit" },
    ]);
  });

  it("treats a marker on its own as text, not an empty bullet", () => {
    expect(parseTextBlocks("-")).toEqual([{ kind: "paragraph", text: "-" }]);
  });

  it("collapses runs of blank lines into one gap and drops trailing ones", () => {
    expect(parseTextBlocks("a\n\n\n\nb\n\n\n")).toEqual([
      { kind: "paragraph", text: "a" },
      { kind: "blank", text: "" },
      { kind: "paragraph", text: "b" },
    ]);
  });

  it("never starts with a gap", () => {
    expect(parseTextBlocks("\n\n- one")).toEqual([
      { kind: "bullet", text: "one" },
    ]);
  });

  it("normalises Windows line endings", () => {
    expect(parseTextBlocks("- one\r\n- two")).toEqual([
      { kind: "bullet", text: "one" },
      { kind: "bullet", text: "two" },
    ]);
  });

  it("keeps text that merely contains a dash mid-line intact", () => {
    expect(parseTextBlocks("Replace 2x4 troffers - all floors")).toEqual([
      { kind: "paragraph", text: "Replace 2x4 troffers - all floors" },
    ]);
  });
});

describe("groupTextBlocks", () => {
  it("gathers consecutive bullets into one list", () => {
    const groups = groupTextBlocks(
      parseTextBlocks("Scope Below:\n- one\n- two\n\nAfter\n- three"),
    );
    expect(groups).toEqual([
      { kind: "paragraph", text: "Scope Below:" },
      { kind: "bullets", items: ["one", "two"] },
      { kind: "blank" },
      { kind: "paragraph", text: "After" },
      { kind: "bullets", items: ["three"] },
    ]);
  });

  it("returns nothing for empty text", () => {
    expect(groupTextBlocks(parseTextBlocks(""))).toEqual([]);
  });
});

describe("layoutTextBlocks", () => {
  // Stand-in for jsPDF's splitTextToSize: breaks every N characters, so the
  // narrower width a bullet gets is visible in the result.
  const wrap = (text: string, width: number) => {
    const out: string[] = [];
    for (let i = 0; i < text.length; i += width)
      out.push(text.slice(i, i + width));
    return out.length > 0 ? out : [""];
  };

  it("draws the dot on the first line only and indents the rest", () => {
    const ops = layoutTextBlocks("- abcdefghij", {
      wrap,
      width: 10,
      indent: 4,
    });
    expect(ops).toEqual([
      { kind: "line", text: "abcdef", indent: 4, bullet: true },
      { kind: "line", text: "ghij", indent: 4, bullet: false },
    ]);
  });

  it("wraps a bullet to the narrower column so its text stays inside the page", () => {
    const [first] = layoutTextBlocks("- abcdefghij", {
      wrap,
      width: 10,
      indent: 4,
    });
    // 10 - 4 = 6 characters, not the full 10.
    expect(first.kind === "line" && first.text.length).toBe(6);
  });

  it("gives a paragraph the full column and no indent", () => {
    expect(layoutTextBlocks("abcdefghij", { wrap, width: 10 })).toEqual([
      { kind: "line", text: "abcdefghij", indent: 0, bullet: false },
    ]);
  });

  it("turns a typed blank line into a small gap, not an empty line", () => {
    const ops = layoutTextBlocks("one\n\ntwo", { wrap, width: 10, gap: 2 });
    expect(ops).toEqual([
      { kind: "line", text: "one", indent: 0, bullet: false },
      { kind: "gap", height: 2 },
      { kind: "line", text: "two", indent: 0, bullet: false },
    ]);
  });

  it("emits one op per printed line, so each can be page-checked", () => {
    const scope = [
      "Scope Below:",
      ...Array.from({ length: 40 }, (_, i) => `- item ${i}`),
    ].join("\n");
    const ops = layoutTextBlocks(scope, { wrap, width: 40 });
    expect(ops).toHaveLength(41);
    expect(ops.every((op) => op.kind === "line")).toBe(true);
  });

  it("returns nothing for empty text", () => {
    expect(layoutTextBlocks("", { wrap, width: 10 })).toEqual([]);
  });
});
