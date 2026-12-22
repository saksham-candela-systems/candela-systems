import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@tanstack/react-start/server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("@/services/db/__tests__/fakeSql");
  return { ...actual, ...stubs };
});

const { FakeDb } = await import("@/services/db/__tests__/fakeDb");
const schema = await import("@/server/db/schema");
const B = await import("../aiBudget");
const { sheetFromOcr } = await import("../titleBlockOcr");
const { isSheetNumber } = await import("@/lib/takeoff/lighting/pageAnalysis");

let db: InstanceType<typeof FakeDb>;
const row = () =>
  db.all(schema.lightingTakeoffs)[0] as unknown as {
    aiCalls: number;
    aiCallLimit: number;
    aiStartedAt: Date | null;
  };
beforeEach(() => {
  db = new FakeDb({ lightingTakeoffs: schema.lightingTakeoffs });
  holder.db = db;
  db.seed(schema.lightingTakeoffs, [
    {
      id: 1,
      projectId: 1,
      status: "vision",
      settings: "{}",
      aiCalls: 0,
      aiCallLimit: 30,
      aiDeadlineMs: 300000,
      aiStartedAt: null,
    },
  ]);
});

describe("run-level AI budget", () => {
  it("parallel reservations never exceed the 30-attempt limit", async () => {
    const grants = await Promise.all(
      Array.from({ length: 40 }, () => B.reserveAiCalls(1, 2)),
    );
    const granted = grants.reduce((a, g) => a + g.granted, 0);
    expect(granted).toBeLessThanOrEqual(30);
    expect(row().aiCalls).toBe(granted);
    expect(row().aiStartedAt).not.toBeNull();
  });

  it("unused reserved attempts are refunded; exhaustion grants nothing", async () => {
    const g = await B.reserveAiCalls(1, 2);
    expect(g.granted).toBe(2);
    await B.refundAiCalls(1, 1);
    expect(row().aiCalls).toBe(1);
    row().aiCalls = 30;
    expect((await B.reserveAiCalls(1, 2)).granted).toBe(0);
    expect((await B.aiBudgetLeft(1)).reason).toMatch(/attempt limit/);
  });

  it("the five-minute deadline ends the automatic pass", async () => {
    row().aiStartedAt = new Date(Date.now() - 301_000);
    expect((await B.reserveAiCalls(1, 1)).granted).toBe(0);
    expect((await B.aiBudgetLeft(1)).reason).toMatch(/time limit/);
  });

  it("Continue opens a new bounded pass (never spends past it automatically)", async () => {
    row().aiCalls = 30;
    row().aiStartedAt = new Date(Date.now() - 400_000);
    await B.continueAiBudget(1);
    const s = await B.aiBudgetLeft(1);
    expect(s).toMatchObject({
      used: 30,
      limit: 60,
      calls: 30,
      exhausted: false,
    });
  });

  it("a reservation's deadline caps the request deadline", async () => {
    const g = await B.reserveAiCalls(1, 1);
    expect(g.deadlineAt - Date.now()).toBeLessThanOrEqual(300_000);
    expect(g.deadlineAt - Date.now()).toBeGreaterThan(290_000);
  });
});

describe("title-block OCR sheet pick", () => {
  it("prefers the token after the DRAWING NO. label (Ardsley p.6 OCR text)", () => {
    const text =
      "-02-2025  BID  15-2025  S.E.D. SUBMISSION  -31-2024  0% CD SUBMISSION  DATE  ISSUED TO  SIZE  DRAWING NO.  x42  AMS  a=  NOTED  CC-2.0  NN BY  FILE NO.  -&D  23513.03";
    expect(sheetFromOcr(text, isSheetNumber)).toBe("CC-2.0");
  });
  it("returns null when nothing looks like a sheet number", () => {
    expect(
      sheetFromOcr("DATE ISSUED TO SCALE NOTED", isSheetNumber),
    ).toBeNull();
  });
});
