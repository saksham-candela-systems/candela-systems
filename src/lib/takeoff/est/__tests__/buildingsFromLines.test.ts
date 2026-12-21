import { describe, expect, it } from "vitest";
import type { BidResult } from "@/lib/takeoff/bid/types";
import {
  estimateLinesFromBid,
  estimateSettingsFromBid,
} from "@/lib/takeoff/est/fromBid";
import {
  buildEstimateSheets,
  writeEstimateWorkbook,
} from "@/lib/takeoff/est/workbook";

const line = (id: string, building: string, qty: number) => ({
  id,
  trade: "electrical",
  csi: "265100",
  csiTitle: "Lighting",
  csiFromSpecs: false,
  scope: "new",
  code: null,
  unit: "EA",
  perSheet: {},
  scheduleSource: null,
  scheduleQty: null,
  details: "",
  notes: [],
  rateSource: "synthetic",
  building,
  viewScope: "BASE",
  qty,
  dwg: `${building}-E201`,
  description: "Type A troffer",
  category: "lighting_fixture",
  system: "lighting_fixture",
  materialRate: 5,
  laborHours: 1,
});

describe("buildings come from the lines, not only the sheet index", () => {
  it("a priced AMS/CRES line is never dropped when the sheet index is empty", () => {
    const bid = {
      builtAt: "2026-12-18T00:00:00Z",
      header: { projectName: "Synthetic", sources: {} },
      prefixesFound: ["E"],
      index: [],
      unreadable: [],
      specSections: [],
      lines: [line("a", "AMS", 10), line("c", "CRES", 4)],
      alternates: [],
      allowances: [],
      checks: [],
      openItems: [],
      mismatches: [],
      blockers: [],
    } as unknown as BidResult;
    const st = estimateSettingsFromBid(bid, {}, []);
    expect(st.buildings.map((b) => b.code).sort()).toEqual(["AMS", "CRES"]);
    const sheets = buildEstimateSheets(estimateLinesFromBid(bid), st);
    const names = sheets.map((s) => s.name);
    expect(names).toContain("Electrical - AMS");
    expect(names).toContain("Electrical - Cres");
    expect(
      writeEstimateWorkbook(estimateLinesFromBid(bid), st).bytes.length,
    ).toBeGreaterThan(0);
  });
});
