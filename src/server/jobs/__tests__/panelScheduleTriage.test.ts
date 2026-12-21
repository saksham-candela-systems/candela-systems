// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server-only", () => ({}));
const { deviceTriageAll } = await import("@/server/takeoff/lightingPackage");

const sheet = (kind: string, page: number) => ({
  sheet: `E60${page}`,
  title: "PANEL SCHEDULES",
  kind,
  fileName: "e.pdf",
  fileSha: "s",
  page,
  status: "current",
  superseded: false,
});

describe("panel / equipment schedules", () => {
  it("a scanned panel schedule goes to the reader for equipment only; a text one does not", () => {
    const out = deviceTriageAll(
      {
        sheets: [sheet("panel_schedule", 1), sheet("panel_schedule", 2)],
      } as never,
      [
        {
          fileSha: "s",
          page: 1,
          fileKind: "drawings",
          hasText: false,
          textItems: [],
        },
        {
          fileSha: "s",
          page: 2,
          fileKind: "drawings",
          hasText: true,
          textItems: [["LP-1", 0, 0, 1, 1]],
        },
      ] as never,
      [],
      () => [],
    );
    const scanned = out.find((t) => t.p.page === 1);
    const text = out.find((t) => t.p.page === 2);
    expect(scanned?.triage).toMatchObject({
      disposition: "include",
      equipmentOnly: true,
    });
    expect(scanned?.systems).toEqual(["electrical"]);
    expect(text?.triage.disposition).toBe("exclude");
  });
});
