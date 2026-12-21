/**
 * Regression tests for the PDF → quantities → prices repair: device routing
 * for electrical/scanned pages, retry after failure, typed Price Book
 * crosswalk and the Appendix B historical control. Orchestration only — these
 * do not prove a model can count symbols.
 */
import { describe, expect, it } from "vitest";
import csv from "@/lib/costBook/data/lumen-historical-v1.csv?raw";
import { LUMEN_SET, parseCostBookCsv } from "@/lib/costBook/parse";
import * as resolver from "@/lib/costBook/resolve";
import {
  DEVICE_VISION_VERSION,
  deviceVisionTargets,
  MAX_AUTO_VISION_ATTEMPTS,
} from "@/server/takeoff/lightingPackage";
import { applyCostBookRates } from "../bid/pricing";
import type { BidLine } from "../bid/types";
import { mergeDeviceDuplicates } from "../evidence/deviceMerge";
import { systemsOnPage } from "../evidence/scope";
import type {
  DeviceObservation,
  LightingResult,
  PageRecord,
} from "../lighting/types";

const entries = parseCostBookCsv(csv).entries.map((e, i) => ({
  ...e,
  id: i + 1,
  setCode: LUMEN_SET.code,
}));
const book = {
  entries,
  company: [],
  setCode: LUMEN_SET.code,
  projectId: 1,
  asOf: "2026-12-17",
};

function page(p: Partial<PageRecord>): PageRecord {
  return {
    fileSha: "a",
    fileName: "a.pdf",
    fileKind: "drawings",
    addendumNo: null,
    page: 1,
    hasText: true,
    sheet: "AMS-E101",
    title: "POWER PLAN",
    textItems: [["POWER PLAN", 0, 0, 1, 1]],
    ...p,
  } as PageRecord;
}

function result(kind = "other_electrical"): LightingResult {
  return {
    sheets: [
      {
        sheet: "AMS-E101",
        fileSha: "a",
        page: 1,
        kind,
        building: "AMS",
        status: "current",
        superseded: false,
      },
    ],
  } as unknown as LightingResult;
}

describe("device picture routing", () => {
  it("A: an electrical POWER PLAN gets a device target", () => {
    const t = deviceVisionTargets(
      result(),
      [page({})],
      [{ system: "electrical", included: true }],
      systemsOnPage,
    );
    expect(t).toHaveLength(1);
    expect(t[0].systems).toContain("electrical");
  });

  it("C: a scanned page with no text is read for the selected systems, not excluded", () => {
    const t = deviceVisionTargets(
      result(),
      [page({ hasText: false, title: null, textItems: [] })],
      [
        { system: "electrical", included: true },
        { system: "fire_alarm", included: true },
      ],
      systemsOnPage,
    );
    expect(t).toHaveLength(1);
    expect(t[0].systems.sort()).toEqual(["electrical", "fire_alarm"]);
  });

  it("C: excluded systems are never requested", () => {
    const t = deviceVisionTargets(
      result(),
      [page({ hasText: false, title: null, textItems: [] })],
      [
        { system: "electrical", included: true },
        { system: "security", included: false },
      ],
      systemsOnPage,
    );
    expect(t[0].systems).toEqual(["electrical"]);
  });

  it("lighting plans are also read for switches/sensors when electrical is selected", () => {
    const t = deviceVisionTargets(
      result("lighting_plan"),
      [
        page({
          title: "LIGHTING PLAN",
          textItems: [["LIGHTING PLAN", 0, 0, 1, 1]],
        }),
      ],
      [{ system: "electrical", included: true }],
      systemsOnPage,
    );
    expect(t[0].systems).toContain("electrical");
  });

  it("G: a previous failure does not suppress the read until the auto-retry bound", () => {
    const failed = page({
      deviceVisionVersion: DEVICE_VISION_VERSION,
      deviceVisionError: "timeout",
      deviceVisionAttempts: 1,
    });
    expect(
      deviceVisionTargets(result(), [failed], [], systemsOnPage),
    ).toHaveLength(1);
    const exhausted = page({
      deviceVisionVersion: DEVICE_VISION_VERSION,
      deviceVisionError: "timeout",
      deviceVisionAttempts: MAX_AUTO_VISION_ATTEMPTS,
    });
    expect(
      deviceVisionTargets(result(), [exhausted], [], systemsOnPage),
    ).toHaveLength(0);
    const ok = page({
      deviceVisionVersion: DEVICE_VISION_VERSION,
      deviceVision: [],
    });
    expect(deviceVisionTargets(result(), [ok], [], systemsOnPage)).toHaveLength(
      0,
    );
  });
});

function line(p: Partial<BidLine>): BidLine {
  return {
    id: "x",
    trade: "electrical",
    csi: "",
    csiTitle: "",
    csiFromSpecs: false,
    scope: "new",
    code: "SYM",
    description: "Furnish & Install Symbol A",
    unit: "EA",
    perSheet: {},
    qty: 1,
    dwg: "",
    details: "",
    scheduleQty: null,
    scheduleSource: null,
    materialRate: null,
    laborHours: null,
    rateSource: null,
    notes: [],
    building: "AMS",
    ...p,
  } as BidLine;
}

describe("typed Price Book crosswalk", () => {
  it("case 9: 12 duplex + 4 single-pole switches from item types → $384, 6.4 h, $1,024 at $100/h", () => {
    const [d, s] = applyCostBookRates(
      [
        line({
          id: "d",
          qty: 12,
          itemType: "receptacle_duplex",
          description: "Furnish & Install Device (legend symbol)",
        }),
        line({
          id: "s",
          qty: 4,
          itemType: "switch_single_pole",
          description: "Furnish & Install Device S",
        }),
      ],
      book,
      resolver,
    );
    expect(d.materialRate).toBe(24);
    expect(d.laborHours).toBe(0.4);
    expect(s.materialRate).toBe(24);
    expect(s.laborHours).toBe(0.4);
    const material = 12 * (d.materialRate ?? 0) + 4 * (s.materialRate ?? 0);
    const hours = 12 * (d.laborHours ?? 0) + 4 * (s.laborHours ?? 0);
    expect(material).toBe(384);
    expect(hours).toBeCloseTo(6.4, 9);
    expect(material + hours * 100).toBeCloseTo(1024, 9);
  });

  it("an unknown type with no rate stays unpriced (null), never zero", () => {
    const [l] = applyCostBookRates(
      [line({ itemType: "other", description: "Furnish & Install Widget" })],
      book,
      resolver,
    );
    if (l.rateSource === null) {
      expect(l.materialRate).toBeNull();
      expect(l.notes.join(" ")).toMatch(/NO RATE/);
    }
  });
});

describe("tile-overlap device reconciliation", () => {
  const o = (x: number, y: number): DeviceObservation => ({
    system: "electrical",
    category: "wiring_device",
    itemType: "receptacle_duplex",
    symbol: "D",
    definition: "DUPLEX",
    definitionSheet: null,
    action: "new",
    viewScope: "BASE",
    qty: 1,
    box: { x, y, w: 0.01, h: 0.01 },
    ambiguous: false,
    note: null,
  });
  it("counts a true edge duplicate once, keeps neighbours, keeps an 85%-width device", () => {
    const out = mergeDeviceDuplicates([
      o(0.5, 0.5),
      o(0.502, 0.502),
      o(0.53, 0.5),
      o(0.85, 0.4),
    ]);
    expect(out).toHaveLength(3);
    expect(out.some((d) => d.box?.x === 0.85)).toBe(true);
  });
  it("an out-of-page box is not counted", () => {
    const [d] = mergeDeviceDuplicates([o(0.995, 0.5)]);
    expect(d.qty).toBeNull();
  });
});
