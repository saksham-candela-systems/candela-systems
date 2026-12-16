import { beforeEach, describe, expect, it, vi } from "vitest";
import * as S from "@/server/db/schema";
import { FakeDb } from "./fakeDb";
import { getDb } from "@/lib/db";

const holder = vi.hoisted(() => ({ db: null as unknown }));
const write = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({ name: "Reviewer", email: null }),
}));
vi.mock("@/services/db/sheetWriteService", () => ({
  applySheetOpsToProject: write,
}));
vi.mock("drizzle-orm", async (original) => ({
  ...(await original<typeof import("drizzle-orm")>()),
  ...(await import("./fakeSql")),
}));
const { addDrawingItems, locateDrawingRead, applyDrawingChange } = await import(
  "@/services/db/drawingReadService"
);
let db: FakeDb;

beforeEach(async () => {
  db = new FakeDb({
    projects: S.projects,
    files: S.files,
    takeoffRuns: S.takeoffRuns,
    takeoffRows: S.takeoffRows,
  });
  holder.db = db;
  await getDb();
  write
    .mockReset()
    .mockResolvedValue({ sheetRevision: 4, addedRowIds: ["drawing-r1"] });
  await db.insert(S.projects).values({ id: 1, name: "Project" });
  await db.insert(S.files).values({
    id: 9,
    projectId: 1,
    filename: "Plans.pdf",
    s3Key: "uploads/plans.pdf",
  });
  await db
    .insert(S.takeoffRuns)
    .values({ id: 3, projectId: 1, status: "partial", drawingFileIds: "[9]" });
  await db.insert(S.takeoffRows).values({
    id: "r1",
    runId: 3,
    rowKey: "fire_alarm|SD|new",
    description: "Detector",
    unit: "EA",
    qty: 3,
    qtyBasis: "counted",
    reviewStatus: "proposed",
    itemKind: "equipment",
    materialRate: null,
    laborHours: null,
    rateStatus: "unmatched",
    sheetRowId: null,
  });
});

it("restores the saved run by project file or existing upload key", async () => {
  expect(
    await locateDrawingRead({ data: { projectId: 1, fileId: 9 } }),
  ).toMatchObject({ runId: 3, fileId: 9 });
  expect(
    await locateDrawingRead({
      data: { projectId: 1, s3Key: "uploads/plans.pdf" },
    }),
  ).toMatchObject({ runId: 3 });
  await expect(
    locateDrawingRead({ data: { projectId: 2, fileId: 9 } }),
  ).rejects.toThrow();
});

it("uses the canonical writer, permits missing prices, and persists accepted identity", async () => {
  await addDrawingItems({
    data: { projectId: 1, runId: 3, rowIds: ["r1", "r1"] },
  });
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][0]).toMatchObject({
    projectId: 1,
    source: "manual",
    ops: [
      {
        type: "add_row",
        ifAbsent: true,
        rowId: "drawing-r1",
        values: {
          unresolvedRates: "materialCost,laborMinutes",
          ledRetrofit: "",
          itemKind: "equipment",
        },
      },
    ],
  });
  const [row] = await db.select().from(S.takeoffRows);
  expect(row).toMatchObject({
    sheetRowId: "drawing-r1",
    reviewStatus: "accepted",
  });
  await addDrawingItems({ data: { projectId: 1, runId: 3, rowIds: ["r1"] } });
  expect(write.mock.calls[1][0].ops[0]).toMatchObject({
    rowId: "drawing-r1",
    ifAbsent: true,
  });
});

it("refuses another project, empty selections, failed reads and unresolved quantities before writing", async () => {
  await expect(
    addDrawingItems({ data: { projectId: 2, runId: 3, rowIds: ["r1"] } }),
  ).rejects.toThrow();
  await expect(
    addDrawingItems({ data: { projectId: 1, runId: 3, rowIds: [] } }),
  ).rejects.toThrow();
  await db.update(S.takeoffRows).set({ qty: null });
  await expect(
    addDrawingItems({ data: { projectId: 1, runId: 3, rowIds: ["r1"] } }),
  ).rejects.toThrow(/quantity/);
  await db.update(S.takeoffRuns).set({ status: "failed" });
  await expect(
    addDrawingItems({ data: { projectId: 1, runId: 3, rowIds: ["r1"] } }),
  ).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();
});

it("does not mark accepted when a sheet write fails", async () => {
  write.mockRejectedValueOnce(new Error("Conflict"));
  await expect(
    addDrawingItems({ data: { projectId: 1, runId: 3, rowIds: ["r1"] } }),
  ).rejects.toThrow("Conflict");
  const [row] = await db.select().from(S.takeoffRows);
  expect(row.sheetRowId).toBeNull();
});

it("revision updates carry the conflict guard and do not write any price", async () => {
  await db
    .update(S.takeoffRows)
    .set({ sheetRowId: "drawing-r1", changeKind: "changed" });
  await applyDrawingChange({
    data: { projectId: 1, runId: 3, rowId: "r1", baseRevision: 7 },
  });
  expect(write.mock.calls[0][0].baseRevision).toBe(7);
  expect(
    write.mock.calls[0][0].ops.map((op: { field: string }) => op.field),
  ).toEqual(["drawingSource", "itemKind", "description", "qty", "unit"]);
});

describe("drawing reads on an unfinished new-project form", () => {
  beforeEach(async () => {
    db = new FakeDb({
      projects: S.projects,
      projectDrafts: S.projectDrafts,
      files: S.files,
      takeoffRuns: S.takeoffRuns,
      takeoffRows: S.takeoffRows,
    });
    holder.db = db;
    write.mockReset();
    await db.insert(S.projectDrafts).values({
      id: 5,
      ownerKey: "me",
      payload: JSON.stringify({
        attachedFiles: [
          {
            s3Key: "uploads/drafts/plans.pdf",
            filename: "Plans.pdf",
            size: 10,
          },
        ],
      }),
    });
  });

  it("registers the draft's PDF and only finds reads made on that draft", async () => {
    const found = await locateDrawingRead({
      data: { projectId: -5, s3Key: "uploads/drafts/plans.pdf" },
    });
    expect(found.runId).toBeUndefined();
    const file = db.all(S.files).find((f) => f.id === found.fileId);
    expect(file).toMatchObject({ draftId: 5, projectId: null });

    await expect(
      locateDrawingRead({
        data: { projectId: -5, s3Key: "uploads/other.pdf" },
      }),
    ).rejects.toThrow("attached to this form");
  });

  it("hands selected rows back to the form instead of writing a project sheet", async () => {
    await db.insert(S.takeoffRuns).values({
      id: 7,
      projectId: null,
      draftId: 5,
      status: "ready",
      drawingFileIds: "[]",
    });
    await db.insert(S.takeoffRows).values({
      id: "d1",
      runId: 7,
      rowKey: "electrical|A|new",
      description: "Downlight",
      unit: "EA",
      qty: 4,
      qtyBasis: "counted",
      reviewStatus: "proposed",
      itemKind: "fixture",
      materialRate: null,
      laborHours: null,
      rateStatus: "unmatched",
      sheetRowId: null,
    });
    const r = await addDrawingItems({
      data: { projectId: -5, runId: 7, rowIds: ["d1"] },
    });
    expect(write).not.toHaveBeenCalled();
    expect(r.draftRows).toEqual([
      expect.objectContaining({
        id: "drawing-d1",
        description: "Downlight",
        qty: 4,
      }),
    ]);
    await expect(
      addDrawingItems({ data: { projectId: -6, runId: 7, rowIds: ["d1"] } }),
    ).rejects.toThrow();
  });
});

describe("drawing evidence for a costing line", () => {
  it("lists linked pages first, then pages named by its sheet reference", async () => {
    const { getDrawingEvidence } = await import(
      "@/services/db/drawingReadService"
    );
    db = new FakeDb({
      files: S.files,
      takeoffRows: S.takeoffRows,
      takeoffSheets: S.takeoffSheets,
      takeoffDetections: S.takeoffDetections,
    });
    holder.db = db;
    await db
      .insert(S.files)
      .values({ id: 9, filename: "Plans.pdf", s3Key: "k" });
    await db.insert(S.takeoffRows).values({
      id: "r1",
      runId: 3,
      rowKey: "electrical|A|new",
      description: "Downlight",
      unit: "EA",
      qty: 5,
      dwg: "E.201, E.202",
    });
    await db.insert(S.takeoffSheets).values([
      { id: 1, runId: 3, fileId: 9, pageNumber: 4, sheetLabel: "E.201" },
      { id: 2, runId: 3, fileId: 9, pageNumber: 5, sheetLabel: "E.202" },
      { id: 3, runId: 3, fileId: 9, pageNumber: 6, sheetLabel: "E.203" },
    ]);
    await db.insert(S.takeoffDetections).values({
      id: "d1",
      runId: 3,
      sheetId: 2,
      rowId: "r1",
      qty: 3,
      note: "3 in corridor",
    });
    const r = await getDrawingEvidence({ data: { runId: 3, rowId: "r1" } });
    expect(r.pages.map((p) => [p.sheetLabel, p.pageNumber, p.qty])).toEqual([
      ["E.202", 5, 3],
      ["E.201", 4, null],
    ]);
    expect(r.pages[0]).toMatchObject({
      filename: "Plans.pdf",
      notes: ["3 in corridor"],
    });
  });
});
