import { describe, expect, it } from "vitest";
import {
  expandSheetRange,
  extractSheetRefs,
  missingReferences,
  normalizeSheetId,
} from "../sheetIds";

describe("sheet identifiers", () => {
  it("normalises E201 / E.201 / e-201 to one key", () => {
    expect(normalizeSheetId("E.201")).toBe("E201");
    expect(normalizeSheetId("e-201")).toBe("E201");
    expect(normalizeSheetId("E 201")).toBe("E201");
  });

  it("expands ranges like AX100-AX104", () => {
    expect(expandSheetRange("AX100-AX104")).toEqual([
      "AX100",
      "AX101",
      "AX102",
      "AX103",
      "AX104",
    ]);
    expect(expandSheetRange("A109")).toEqual(["A109"]);
  });

  it("finds references in DWG text", () => {
    expect(extractSheetRefs("E.201, LS101 & A109")).toEqual([
      "E201",
      "LS101",
      "A109",
    ]);
  });

  it("reports referenced drawings that were not supplied", () => {
    const missing = missingReferences(
      ["E201", "AX100-AX102", "LS101", "E.101"],
      ["E.101", "E.201"],
    );
    expect(missing).toEqual(["AX100", "AX101", "AX102", "LS101"]);
  });
});
