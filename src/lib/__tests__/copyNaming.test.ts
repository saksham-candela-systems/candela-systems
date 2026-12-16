import { describe, expect, it } from "vitest";
import { hasCopySuffix, nextCopyName, stripCopySuffix } from "@/lib/copyNaming";

describe("stripCopySuffix", () => {
  it("leaves an ordinary name alone", () => {
    expect(stripCopySuffix("ASA-2026-014")).toBe("ASA-2026-014");
    expect(stripCopySuffix("Rogers Park Warehouse")).toBe(
      "Rogers Park Warehouse",
    );
  });

  it("strips the suffix it produces", () => {
    expect(stripCopySuffix("ASA-2026-014-COPY")).toBe("ASA-2026-014");
    expect(stripCopySuffix("ASA-2026-014-COPY-2")).toBe("ASA-2026-014");
    expect(stripCopySuffix("ASA-2026-014-COPY-17")).toBe("ASA-2026-014");
  });

  it("strips the wording earlier versions wrote", () => {
    expect(stripCopySuffix("Rogers Park (Copy)")).toBe("Rogers Park");
    expect(stripCopySuffix("Rogers Park (Copy 3)")).toBe("Rogers Park");
  });

  it("unstacks a suffix that already compounded", () => {
    // What the old code produced when a copy was copied.
    expect(stripCopySuffix("ASA-2026-014-COPY-COPY")).toBe("ASA-2026-014");
    expect(stripCopySuffix("Rogers Park (Copy) (Copy)")).toBe("Rogers Park");
  });

  it("keeps a name that is nothing but a suffix", () => {
    // Stripping to nothing would lose the row's only identity.
    expect(stripCopySuffix("-COPY")).toBe("-COPY");
  });

  it("recognises a copy by its name", () => {
    expect(hasCopySuffix("ASA-2026-014-COPY")).toBe(true);
    expect(hasCopySuffix("ASA-2026-014-copy-4")).toBe(true);
    expect(hasCopySuffix("ASA-2026-014")).toBe(false);
  });
});

describe("nextCopyName", () => {
  it("adds the first suffix when nothing is taken", () => {
    expect(nextCopyName("ASA-2026-014", [])).toBe("ASA-2026-014-COPY");
  });

  it("takes the next free number when earlier copies exist", () => {
    expect(
      nextCopyName("ASA-2026-014", ["ASA-2026-014", "ASA-2026-014-COPY"]),
    ).toBe("ASA-2026-014-COPY-2");
    expect(
      nextCopyName("ASA-2026-014", [
        "ASA-2026-014",
        "ASA-2026-014-COPY",
        "ASA-2026-014-COPY-2",
      ]),
    ).toBe("ASA-2026-014-COPY-3");
  });

  it("never produces -COPY-COPY when a copy is copied", () => {
    expect(
      nextCopyName("ASA-2026-014-COPY", ["ASA-2026-014", "ASA-2026-014-COPY"]),
    ).toBe("ASA-2026-014-COPY-2");
    expect(
      nextCopyName("ASA-2026-014-COPY-2", [
        "ASA-2026-014",
        "ASA-2026-014-COPY",
        "ASA-2026-014-COPY-2",
      ]),
    ).toBe("ASA-2026-014-COPY-3");
  });

  it("reuses a gap left by a deleted copy", () => {
    // -COPY was deleted, so it is free again: a count would have said -COPY-3.
    expect(
      nextCopyName("ASA-2026-014", ["ASA-2026-014", "ASA-2026-014-COPY-2"]),
    ).toBe("ASA-2026-014-COPY");
  });

  it("treats taken names case-insensitively", () => {
    expect(nextCopyName("ASA-2026-014", ["asa-2026-014-copy"])).toBe(
      "ASA-2026-014-COPY-2",
    );
  });

  it("ignores surrounding whitespace in what is taken", () => {
    expect(nextCopyName("ASA-2026-014", ["  ASA-2026-014-COPY  "])).toBe(
      "ASA-2026-014-COPY-2",
    );
  });

  it("works for display names as well as codes", () => {
    expect(
      nextCopyName("Rogers Park Warehouse", ["Rogers Park Warehouse"]),
    ).toBe("Rogers Park Warehouse-COPY");
    expect(
      nextCopyName("Rogers Park Warehouse (Copy)", [
        "Rogers Park Warehouse",
        "Rogers Park Warehouse-COPY",
      ]),
    ).toBe("Rogers Park Warehouse-COPY-2");
  });

  it("falls back to something unique rather than colliding", () => {
    const taken = [
      "X",
      ...Array.from({ length: 12 }, (_, i) =>
        i === 0 ? "X-COPY" : `X-COPY-${i + 1}`,
      ),
    ];
    // A low limit makes the fallback observable without building 500 names.
    const result = nextCopyName("X", taken, { limit: 3 });
    expect(taken).not.toContain(result);
    expect(result.startsWith("X-COPY-")).toBe(true);
  });

  it("is stable across 20 successive copies", () => {
    const taken = ["IL-20260826-SIR"];
    const produced: string[] = [];
    for (let i = 0; i < 20; i++) {
      // Each round copies the newest copy, as a user clicking Copy would.
      const next = nextCopyName(taken[taken.length - 1], taken);
      produced.push(next);
      taken.push(next);
    }
    expect(new Set(produced).size).toBe(20);
    expect(produced[0]).toBe("IL-20260826-SIR-COPY");
    expect(produced[1]).toBe("IL-20260826-SIR-COPY-2");
    expect(produced[19]).toBe("IL-20260826-SIR-COPY-20");
    expect(produced.some((name) => name.includes("COPY-COPY"))).toBe(false);
  });
});
