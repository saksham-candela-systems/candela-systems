import { describe, expect, it } from "vitest";
import { pageRanges, selectRelevantPages } from "../pdfPageFilter";

const filler =
  "This section describes the general terms and conditions of the agreement between the parties.";

describe("selectRelevantPages", () => {
  it("keeps every page of a short document", () => {
    const pages = [1, 2, 3].map((page) => ({ page, text: filler }));
    expect(selectRelevantPages(pages).skipped).toEqual([]);
  });

  it("keeps fixture pages, their neighbours, scans and the first pages", () => {
    const pages = Array.from({ length: 20 }, (_, i) => ({
      page: i + 1,
      text: filler,
    }));
    pages[9].text = "Fixture schedule: 2x4 LED troffer 40W qty 48 $112";
    pages[15].text = "";
    const r = selectRelevantPages(pages);
    expect(r.keep).toEqual([1, 2, 9, 10, 11, 16]);
    expect(pageRanges(r.skipped)).toBe("3–8, 12–15, 17–20");
  });
});
