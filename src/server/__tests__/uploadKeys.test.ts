import { describe, it, expect } from "vitest";
import { filenameFromKey } from "@/server/uploadKeys";

describe("filenameFromKey", () => {
  it("strips the storage prefix this app adds", () => {
    // uploads/<folder>/<timestamp>-<index>-<name>
    expect(filenameFromKey("uploads/drafts/1788433362475-0-audit.csv")).toBe(
      "audit.csv",
    );
    // …and the older form without an index.
    expect(
      filenameFromKey("uploads/unassigned/1785386718502-UW (1).xlsx"),
    ).toBe("UW (1).xlsx");
  });

  it("keeps dashes that belong to the filename", () => {
    expect(
      filenameFromKey("uploads/4/1788433362475-0-brisa-padel-clubs-2026.csv"),
    ).toBe("brisa-padel-clubs-2026.csv");
  });

  it("leaves a name that merely starts with digits alone", () => {
    // Not a timestamp — too short to be one, so nothing is stripped.
    expect(filenameFromKey("uploads/4/2026-audit.csv")).toBe("2026-audit.csv");
    expect(filenameFromKey("uploads/4/123-report.pdf")).toBe("123-report.pdf");
  });

  it("never returns an empty name", () => {
    expect(filenameFromKey("uploads/4/1788433362475-0-")).toBe(
      "1788433362475-0-",
    );
    expect(filenameFromKey("")).toBe("file");
  });
});
