import { describe, expect, it } from "vitest";
import {
  type FeederRoute,
  measureFeederRoute,
  resolveRouteSheet,
  type RouteSheetRow,
  routeVerticesError,
} from "../feeders";

const sheets: RouteSheetRow[] = [
  {
    id: 11,
    sheetLabel: "E311",
    building: "AMS",
    fileHash: "a".repeat(64),
    pageNumber: 4,
    scaleText: '1/8" = 1\'-0"',
    scaleNone: false,
    widthPt: 3024,
    heightPt: 2160,
  },
  {
    id: 12,
    sheetLabel: "E311",
    building: "CRES",
    fileHash: "c".repeat(64),
    pageNumber: 9,
    scaleText: '1/4" = 1\'-0"',
    scaleNone: false,
    widthPt: 3024,
    heightPt: 2160,
  },
  {
    id: 13,
    sheetLabel: "E900",
    building: "AMS",
    fileHash: "a".repeat(64),
    pageNumber: 7,
    scaleText: null,
    scaleNone: true,
    widthPt: 3024,
    heightPt: 2160,
  },
];
const route = (r: Partial<FeederRoute>): FeederRoute => ({
  sheetLabel: "E311",
  vertices: [
    { x: 100, y: 100 },
    { x: 820, y: 100 },
  ],
  scaleLabel: null,
  ...r,
});
const measure = (r: FeederRoute) => {
  const f = resolveRouteSheet(r, sheets);
  if ("error" in f) return f;
  return measureFeederRoute({
    route: r,
    sheetScaleText: f.sheet.scaleText,
    sheetScaleNone: f.sheet.scaleNone,
  });
};

describe("measured routes bind to the exact source sheet", () => {
  it("AMS-E311 at 1/8in=1ft: 720 pt = 80 ft", () => {
    expect(measure(route({ sheetLabel: "AMS-E311" }))).toMatchObject({
      feet: 80,
      basis: "measured",
    });
    expect(measure(route({ sheetId: 11 }))).toMatchObject({ feet: 80 });
  });
  it("CRES-E311 at 1/4in=1ft: 720 pt = 40 ft — never AMS's scale", () => {
    expect(measure(route({ sheetLabel: "CRES-E311" }))).toMatchObject({
      feet: 40,
    });
    expect(measure(route({ sheetId: 12 }))).toMatchObject({ feet: 40 });
    expect(measure(route({ building: "CRES" }))).toMatchObject({ feet: 40 });
  });
  it("a bare ambiguous E311 is rejected, not resolved by row order", () => {
    const r = measure(route({}));
    expect(r).toMatchObject({
      error: expect.stringMatching(/ambiguous.*AMS.*CRES/),
    });
  });
  it("a sheet id contradicting the building is rejected", () => {
    expect(
      resolveRouteSheet(route({ sheetId: 11, building: "CRES" }), sheets),
    ).toHaveProperty("error");
  });
  it("NTS stays unmeasurable", () => {
    expect(measure(route({ sheetLabel: "E900" }))).toMatchObject({
      feet: null,
      basis: "unknown",
    });
  });
  it("points are validated in the source sheet's PDF-point frame", () => {
    expect(
      routeVerticesError(
        [
          { x: 0, y: 0 },
          { x: 4000, y: 10 },
        ],
        sheets[0],
      ),
    ).toMatch(/inside the sheet/);
    expect(
      routeVerticesError(
        [
          { x: -1, y: 0 },
          { x: 10, y: 10 },
        ],
        sheets[0],
      ),
    ).toMatch(/inside/);
    expect(routeVerticesError([{ x: 1, y: 1 }], sheets[0])).toMatch(
      /two points/,
    );
    expect(
      routeVerticesError(
        [
          { x: 1, y: 1 },
          { x: 2, y: 2 },
        ],
        sheets[0],
      ),
    ).toBeNull();
  });
});
