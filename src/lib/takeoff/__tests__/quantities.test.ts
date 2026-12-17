import { describe, expect, it } from "vitest";
import {
  aggregateDetections,
  type DetectionInput,
  decideDetections,
  type FeederCalc,
  FeederInputError,
  feederBasis,
  feederQuantities,
  measurePolylineFeet,
} from "../quantities";

function det(p: Partial<DetectionInput> & { id: string }): DetectionInput {
  return {
    sheetId: 1,
    sheetLabel: "E.201",
    sheetKey: "E201",
    sheetKind: "plan",
    floor: "Level 2",
    symbolKey: "SD",
    tag: "SD",
    discipline: "fire_alarm",
    condition: "new",
    region: "Corridor",
    qty: 1,
    unit: "EA",
    basis: "counted",
    context: "plan",
    ambiguous: false,
    locator: null,
    ...p,
  };
}

describe("count aggregation and duplicate prevention", () => {
  it("adds legitimate repeated devices across rooms and sheets", () => {
    const ds = [
      det({ id: "a", qty: 3, region: "Room 201" }),
      det({ id: "b", qty: 2, region: "Room 202" }),
      det({
        id: "c",
        qty: 4,
        sheetId: 2,
        sheetLabel: "E.202",
        sheetKey: "E202",
        region: "Room 301",
      }),
    ];
    const rows = aggregateDetections(ds, decideDetections(ds));
    expect(rows).toHaveLength(1);
    expect(rows[0].qty).toBe(9);
    expect(rows[0].calcText).toBe("E.201: 5 + E.202: 4");
  });

  it("never counts legend symbols, schedule entries or enlarged details", () => {
    const ds = [
      det({ id: "plan", qty: 5 }),
      det({ id: "legend", qty: 1, context: "legend" }),
      det({ id: "sched", qty: 1, context: "schedule" }),
      det({ id: "detail", qty: 2, context: "enlarged_detail" }),
      det({
        id: "legendsheet",
        qty: 1,
        sheetId: 9,
        sheetKey: "E001",
        sheetKind: "legend",
      }),
    ];
    const decisions = decideDetections(ds);
    expect(
      decisions
        .filter((d) => d.excludedReason)
        .map((d) => d.id)
        .sort(),
    ).toEqual(["detail", "legend", "legendsheet", "sched"]);
    expect(aggregateDetections(ds, decisions)[0].qty).toBe(5);
  });

  it("drops riser equipment already counted on a plan, but keeps riser-only items flagged", () => {
    const ds = [
      det({ id: "plan", symbolKey: "FACP", qty: 1 }),
      det({
        id: "riser",
        symbolKey: "FACP",
        qty: 1,
        sheetId: 5,
        sheetKey: "FA601",
        sheetKind: "riser",
        context: "riser",
      }),
      det({
        id: "riserOnly",
        symbolKey: "NAC",
        qty: 2,
        sheetId: 5,
        sheetKey: "FA601",
        sheetKind: "riser",
        context: "riser",
      }),
    ];
    const decisions = decideDetections(ds);
    expect(decisions.find((d) => d.id === "riser")?.excludedReason).toMatch(
      /riser/,
    );
    expect(
      decisions.find((d) => d.id === "riserOnly")?.excludedReason,
    ).toBeNull();
    const nac = aggregateDetections(ds, decisions).find(
      (r) => r.symbolKey === "NAC",
    );
    expect(nac?.qty).toBe(2);
    expect(nac?.reasons).toContain("possible_duplicate");
  });

  it("counts the same source page supplied twice only once", () => {
    const ds = [
      det({
        id: "a",
        qty: 4,
        sheetId: 1,
        building: "AMS",
        fileHash: "f",
        page: 2,
        identityVersion: 1,
      }),
      det({
        id: "b",
        qty: 4,
        sheetId: 7,
        building: "AMS",
        fileHash: "f",
        page: 2,
        identityVersion: 1,
      }),
    ];
    expect(aggregateDetections(ds, decideDetections(ds))[0].qty).toBe(4);
  });

  it("keeps variants apart (smoke vs smoke/CO, horn/strobe vs strobe)", () => {
    const ds = [
      det({ id: "1", symbolKey: "SD", qty: 2 }),
      det({ id: "2", symbolKey: "SD:CO", qty: 3 }),
      det({ id: "3", symbolKey: "HS", qty: 1 }),
      det({ id: "4", symbolKey: "S", qty: 1 }),
    ];
    expect(aggregateDetections(ds, decideDetections(ds))).toHaveLength(4);
  });

  it("keeps unknown distinct from zero", () => {
    const ds = [
      det({ id: "a", qty: 3 }),
      det({ id: "b", qty: null, basis: "unknown", region: "Stair" }),
    ];
    const [row] = aggregateDetections(ds, decideDetections(ds));
    expect(row.qty).toBeNull();
    expect(row.knownQty).toBe(3);
    expect(row.basis).toBe("unknown");
    expect(row.reasons).toContain("missing_quantity");

    const zero = [det({ id: "z", qty: 0 })];
    expect(aggregateDetections(zero, decideDetections(zero))[0].qty).toBe(0);
  });

  it("is deterministic for the same input (retry-safe)", () => {
    const ds = [
      det({ id: "a", qty: 1 }),
      det({ id: "b", qty: 2, region: "X" }),
    ];
    expect(aggregateDetections(ds, decideDetections(ds))).toEqual(
      aggregateDetections(ds, decideDetections(ds)),
    );
  });
});

const feeder = (p: Partial<FeederCalc> = {}): FeederCalc => ({
  kind: "feeder",
  from: "MDP",
  to: "Panel A",
  sets: 4,
  conductorsPerSet: 4,
  conductorSize: "500 kcmil",
  conductorMaterial: "CU",
  groundSize: "#2",
  groundsPerSet: 1,
  conduitSize: '4"',
  conduitType: "EMT",
  routeLengthFt: 100,
  lengthBasis: "assumed",
  allowanceFt: 0,
  allowanceNote: null,
  sourceScaleNone: false,
  ...p,
});

describe("feeders", () => {
  it("4 sets × 4 conductors over an assumed 100 ft → 1,600 LF conductor, 400 LF conduit", () => {
    const q = feederQuantities(feeder());
    expect(q.conductorLf).toBe(1600);
    expect(q.conduitLf).toBe(400);
    expect(q.groundLf).toBe(400);
    expect(q.explain.conductor).toContain("100 ft assumed");
    expect(feederBasis(feeder())).toBe("assumed");
  });

  it("adds an explicit allowance visibly, never silently", () => {
    const q = feederQuantities(feeder({ allowanceFt: 10 }));
    expect(q.conductorLf).toBe(4 * 4 * 110);
    expect(q.explain.conduit).toContain("+ 10 ft allowance");
    expect(feederQuantities(feeder()).conductorLf).toBe(1600);
  });

  it("an unknown route makes conductor and conduit unknown, not zero", () => {
    const q = feederQuantities(
      feeder({ routeLengthFt: null, lengthBasis: "unknown" }),
    );
    expect(q.conductorLf).toBeNull();
    expect(q.conduitLf).toBeNull();
    expect(
      feederBasis(feeder({ routeLengthFt: null, lengthBasis: "unknown" })),
    ).toBe("unknown");
  });

  it("a stated length is calculated, not assumed", () => {
    expect(feederBasis(feeder({ lengthBasis: "stated" }))).toBe("calculated");
  });

  it("refuses a 'measured' length from a sheet marked Scale: None", () => {
    expect(() =>
      feederQuantities(
        feeder({ lengthBasis: "measured", sourceScaleNone: true }),
      ),
    ).toThrow(FeederInputError);
  });
});

describe("calibrated measurement", () => {
  const cal = {
    a: { x: 0, y: 0 },
    b: { x: 100, y: 0 },
    realFeet: 50,
    pageWidth: 1000,
    pageHeight: 800,
  };
  it("measures a polyline from a two-point calibration", () => {
    expect(
      measurePolylineFeet(
        [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
          { x: 200, y: 100 },
        ],
        { ...cal, rotationDeg: 0 },
      ),
    ).toBe(150);
  });
  it("gives the same length on a rotated page", () => {
    const rotated = { ...cal, rotationDeg: 90 as const };
    expect(
      measurePolylineFeet(
        [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
          { x: 200, y: 100 },
        ],
        rotated,
      ),
    ).toBe(150);
  });
});

describe("general pipeline: repeated sheet copies (Part 1 §3)", () => {
  it("tied copies with different counts are unresolved, never a confirmed sum", () => {
    const ds = [
      det({ id: "a", sheetId: 1, qty: 1 }),
      det({ id: "b", sheetId: 2, qty: 2 }),
    ];
    const dec = decideDetections(ds);
    expect(dec.every((d) => d.excludedReason === null)).toBe(true);
    expect(dec.every((d) => d.unresolvedIssue)).toBe(true);
    const [row] = aggregateDetections(ds, dec);
    expect(row.qty).toBeNull();
    expect(row.reasons).toContain("possible_duplicate");
    expect(row.calcText).toMatch(/unresolved duplicate/);
  });

  it("a model-reported date alone (no issue-block text) cannot supersede", () => {
    const ds = [
      det({ id: "new", sheetId: 1, qty: 4, revisionDate: "2026-03-01" }),
      det({ id: "old", sheetId: 2, qty: 9, revisionDate: "2025-11-01" }),
    ];
    const [row] = aggregateDetections(ds, decideDetections(ds));
    expect(row.qty).toBeNull();
  });

  it("equal counts on different source pages are not proof of a duplicate", () => {
    const ds = [
      det({ id: "a", sheetId: 1, qty: 3, fileHash: "x", identityVersion: 1 }),
      det({ id: "b", sheetId: 2, qty: 3, fileHash: "y", identityVersion: 1 }),
    ];
    const [row] = aggregateDetections(ds, decideDetections(ds));
    expect(row.qty).toBeNull();
  });
});
