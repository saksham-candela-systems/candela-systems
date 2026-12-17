// @vitest-environment node
/**
 * Arithmetic cell entry + change history through the REAL server functions
 * against the live Postgres database (opt-in: RUN_DB_TESTS=1). Uses an
 * isolated synthetic project/takeoff that is deleted afterwards. The signed-
 * in user comes from a mocked session (the same seam the real platform
 * session uses); nothing in the request body can set the actor.
 */
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));
const session = vi.hoisted(() => ({
  user: { name: "Alex Example", email: "alex@example.test" } as {
    name: string | null;
    email: string | null;
  } | null,
}));
vi.mock("@/server/viewer", () => ({
  requireViewer: async (action?: string) => {
    if (!session.user)
      throw new Error(`You need to be signed in to ${action}.`);
    return { authenticated: true, ...session.user };
  },
  getViewerIdentity: async () =>
    session.user
      ? { authenticated: true, ...session.user }
      : { authenticated: false, email: null, name: null },
}));

const enabled = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const d = enabled ? describe : describe.skip;
const rid = () => crypto.randomUUID().replace(/-/g, "");

d("live DB: arithmetic cells + change history (real handlers)", () => {
  let projectId = 0;
  let otherProjectId = 0;
  let runId = 0;
  const rowA = `itest_row_a_${Date.now()}`;
  const rowB = `itest_row_b_${Date.now()}`;

  async function deps() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  const svc = () => import("@/services/db/cellEditService");
  const rowOf = async (id: string) => {
    const { db, S, eq } = await deps();
    const [r] = await db
      .select()
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.id, id));
    return r;
  };
  const state = async () =>
    (await svc()).getTakeoffCellState({ data: { projectId, runId } });
  const save = async (
    rowId: string,
    edits: Record<string, string | null>,
    opts: { requestId?: string; base?: number } = {},
  ) => {
    const s = await state();
    return (await svc()).saveTakeoffRowCells({
      data: {
        projectId,
        runId,
        requestId: opts.requestId ?? rid(),
        items: [
          { rowId, baseRevision: opts.base ?? s.revisions[rowId] ?? 0, edits },
        ],
      },
    });
  };
  const history = async (extra: Record<string, unknown> = {}) =>
    (await svc()).listTableHistory({
      data: { table: "takeoff_rows", projectId, runId, ...extra },
    });

  beforeAll(async () => {
    const { db, S } = await deps();
    const mk = async (name: string) => {
      const [p] = await db
        .insert(S.projects)
        .values({
          referenceCode: `ITEST-${Date.now()}-${name}`,
          name: `Synthetic ${name}`,
          customer: "Synthetic",
          address: "1 Test St",
          city: "Testville",
        } as typeof S.projects.$inferInsert)
        .returning({ id: S.projects.id });
      return p.id;
    };
    projectId = await mk("history A");
    otherProjectId = await mk("history B");
    const [run] = await db
      .insert(S.takeoffRuns)
      .values({
        projectId,
        parserVersion: "itest",
        status: "ready",
        laborRate: 100,
      } as typeof S.takeoffRuns.$inferInsert)
      .returning({ id: S.takeoffRuns.id });
    runId = run.id;
    const base = {
      runId,
      tab: "electrical",
      unit: "EA",
      qtyBasis: "counted",
      reviewStatus: "proposed",
      original: "{}",
    } as const;
    await db.insert(S.takeoffRows).values([
      {
        ...base,
        id: rowA,
        rowKey: rowA,
        description: "Duplex receptacle",
        qty: 2,
        materialRate: 24,
        laborHours: 0.4,
      },
      {
        ...base,
        id: rowB,
        rowKey: rowB,
        description: "Data outlet",
        qty: 1,
        materialRate: 10,
        laborHours: 0.5,
      },
    ] as (typeof S.takeoffRows.$inferInsert)[]);
  });

  afterAll(async () => {
    const { db, S, eq, inArray, like } = await deps();
    await db
      .delete(S.changeEvents)
      .where(eq(S.changeEvents.scopeKey, `takeoff_rows:run:${runId}`));
    await db
      .delete(S.cellInputs)
      .where(inArray(S.cellInputs.rowId, [rowA, rowB]));
    await db
      .delete(S.editRevisions)
      .where(inArray(S.editRevisions.rowId, [rowA, rowB]));
    await db.delete(S.takeoffRows).where(eq(S.takeoffRows.runId, runId));
    await db.delete(S.takeoffRuns).where(eq(S.takeoffRuns.id, runId));
    await db
      .delete(S.projects)
      .where(like(S.projects.referenceCode, "ITEST-%"));
  });

  it("A. 1+1 keeps the raw text; the backend stores and prices with 2", async () => {
    session.user = { name: "Alex Example", email: "alex@example.test" };
    // Change literal 2 → 1+1: equal value, but a real (raw) edit.
    const r = await save(rowA, { qty: "1+1" });
    expect(r).toMatchObject({ ok: true, status: "saved" });
    const row = await rowOf(rowA);
    expect(row.qty).toBe(2);
    expect(typeof row.qty).toBe("number");
    const s = await state();
    expect(
      s.cells.find((c) => c.rowId === rowA && c.field === "qty"),
    ).toMatchObject({ raw: "1+1", value: 2 });
    const { rowResult } = await import("@/lib/takeoff/estimate");
    expect(rowResult(row as never, 100).materialTotal).toBe(48);
    const h = await history({ rowId: rowA });
    expect(h.events[0]).toMatchObject({
      actorKind: "user",
      actorName: "Alex Example",
      actorId: "alex@example.test",
      field: "qty",
      beforeRaw: null,
      afterRaw: "1+1",
      beforeValue: { n: 2 },
      afterValue: { n: 2 },
    });
  });

  it("B. 1+1 → 2+3 logs both representations; a true no-op logs nothing", async () => {
    session.user = { name: "Alex Example", email: "alex@example.test" };
    await save(rowA, { qty: "2+3" });
    expect((await rowOf(rowA)).qty).toBe(5);
    const h = await history({ rowId: rowA, field: "qty" });
    expect(h.events[0]).toMatchObject({
      beforeRaw: "1+1",
      beforeValue: { n: 2 },
      afterRaw: "2+3",
      afterValue: { n: 5 },
    });
    const before = (await history()).total;
    const noop = await save(rowA, { qty: "2+3" });
    expect(noop.status).toBe("noop");
    expect((await history()).total).toBe(before);
  });

  it("C/D. invalid input or a forged value persists nothing and logs nothing", async () => {
    const before = (await history()).total;
    for (const bad of [
      "1+",
      "1/0",
      "alert(1)",
      "a.b",
      "A1+B1",
      `${"(".repeat(40)}1${")".repeat(40)}`,
      "-1",
    ]) {
      const r = await save(rowB, { qty: bad });
      expect(r.ok).toBe(false);
    }
    // A caller-supplied evaluated value is not part of the contract: extra
    // keys are rejected; only raw text is evaluated by the server.
    await expect(
      (await svc()).saveTakeoffRowCells({
        data: {
          projectId,
          runId,
          requestId: rid(),
          items: [
            {
              rowId: rowB,
              baseRevision: 0,
              edits: { qty: "2*3", evaluatedValue: "999" } as never,
            },
          ],
        },
      }),
    ).resolves.toMatchObject({ ok: false });
    expect((await rowOf(rowB)).qty).toBe(1);
    expect((await history()).total).toBe(before);
    // Clearing a nullable input is unknown, not zero.
    await save(rowB, { qty: "" });
    expect((await rowOf(rowB)).qty).toBeNull();
    await save(rowB, { qty: "0" });
    expect((await rowOf(rowB)).qty).toBe(0);
  });

  it("E. stale concurrent edit is refused; a retried request applies once", async () => {
    const s = await state();
    const base = s.revisions[rowB];
    session.user = { name: "Alex Example", email: "alex@example.test" };
    const first = await save(rowB, { qty: "3" }, { base });
    expect(first.status).toBe("saved");
    session.user = { name: "Blair Example", email: "blair@example.test" };
    await expect(save(rowB, { qty: "4" }, { base })).rejects.toThrow(
      /changed by Alex Example/,
    );
    expect((await rowOf(rowB)).qty).toBe(3);
    const req = rid();
    const cur = (await state()).revisions[rowB];
    const a = await save(rowB, { qty: "7" }, { requestId: req, base: cur });
    const b = await save(rowB, { qty: "7" }, { requestId: req, base: cur });
    expect(a.status).toBe("saved");
    expect(b.status).toBe("duplicate");
    const ev = (await history({ rowId: rowB, field: "qty" })).events.filter(
      (e) => e.afterRaw === "7",
    );
    expect(ev).toHaveLength(1);
    expect(ev[0].actorName).toBe("Blair Example");
  });

  it("F. bulk paste is atomic and grouped; text fields are audited; filters + pagination", async () => {
    session.user = { name: "Alex Example", email: "alex@example.test" };
    const s = await state();
    const bad = await (await svc()).saveTakeoffRowCells({
      data: {
        projectId,
        runId,
        requestId: rid(),
        items: [
          {
            rowId: rowA,
            baseRevision: s.revisions[rowA],
            edits: { materialRate: "20+5" },
          },
          {
            rowId: rowB,
            baseRevision: s.revisions[rowB],
            edits: { materialRate: "x" },
          },
        ],
      },
    });
    expect(bad).toMatchObject({
      ok: false,
      rejected: [{ rowId: rowB, field: "materialRate" }],
    });
    expect((await rowOf(rowA)).materialRate).toBe(24); // nothing saved
    const ok = await (await svc()).saveTakeoffRowCells({
      data: {
        projectId,
        runId,
        requestId: rid(),
        items: [
          {
            rowId: rowA,
            baseRevision: s.revisions[rowA],
            edits: { materialRate: "20+5" },
          },
          {
            rowId: rowB,
            baseRevision: s.revisions[rowB],
            edits: {
              materialRate: "(2+3)*4",
              description: "Data outlet (Cat6)",
            },
          },
        ],
      },
    });
    expect(ok.status).toBe("saved");
    expect((await rowOf(rowA)).materialRate).toBe(25);
    expect((await rowOf(rowB)).materialRate).toBe(20);
    const h = await history({ field: "materialRate" });
    expect(
      h.events.slice(0, 2).every((e) => e.operation === "bulk_update"),
    ).toBe(true);
    expect(new Set(h.events.slice(0, 2).map((e) => e.batchId)).size).toBe(1);
    const desc = await history({ field: "description" });
    expect(desc.events[0]).toMatchObject({
      beforeValue: { s: "Data outlet" },
      afterValue: { s: "Data outlet (Cat6)" },
    });
    const byBlair = await history({ actorId: "blair@example.test" });
    expect(
      byBlair.events.every((e) => e.actorId === "blair@example.test"),
    ).toBe(true);
    const p1 = await history({ pageSize: 5, page: 1 });
    const p2 = await history({ pageSize: 5, page: 2 });
    expect(p1.total).toBeGreaterThan(5);
    expect(p1.events[0].id).toBeGreaterThan(p2.events[0].id);
    const future = await history({ from: "2999-01-01T00:00:00.000Z" });
    expect(future.total).toBe(0);
  });

  it("G. another project cannot read or append this takeoff's history; signed-out cannot write", async () => {
    await expect(
      (await svc()).listTableHistory({
        data: { table: "takeoff_rows", projectId: otherProjectId, runId },
      }),
    ).rejects.toThrow(/another project/);
    await expect(
      (await svc()).saveTakeoffRowCells({
        data: {
          projectId: otherProjectId,
          runId,
          requestId: rid(),
          items: [{ rowId: rowA, baseRevision: 0, edits: { qty: "9" } }],
        },
      }),
    ).rejects.toThrow(/another project/);
    session.user = null;
    const before = (await history().catch(() => ({ total: -1 }))).total;
    expect(before).toBe(-1);
    await expect(save(rowA, { qty: "9" }, { base: 0 })).rejects.toThrow(
      /signed in/,
    );
    session.user = { name: "Alex Example", email: "alex@example.test" };
    expect((await rowOf(rowA)).qty).toBe(5);
  });

  it("H. a later system value makes the old raw entry stale (shown as the number)", async () => {
    const { db, S, eq } = await deps();
    await db
      .update(S.takeoffRows)
      .set({ qty: 6 })
      .where(eq(S.takeoffRows.id, rowA));
    const s = await state();
    const c = s.cells.find((x) => x.rowId === rowA && x.field === "qty");
    const { liveRaw } = await import("@/lib/cellEditPlan");
    expect(
      liveRaw(c ? { raw: c.raw, value: c.value } : undefined, 6),
    ).toBeNull();
  });
});

d("live DB: company cost book arithmetic + history (synthetic set)", () => {
  let setId = 0;
  const code = `itest-book-${Date.now()}`;
  async function deps() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  beforeAll(async () => {
    const { db, S } = await deps();
    const [s] = await db
      .insert(S.costBookSets)
      .values({
        code,
        title: "Synthetic book",
        label: "test",
      } as typeof S.costBookSets.$inferInsert)
      .returning({ id: S.costBookSets.id });
    setId = s.id;
    await db.insert(S.costBookEntries).values({
      setId,
      key: "dup_rcpt",
      family: "dup_rcpt",
      trade: "Electrical",
      description: "Duplex receptacle",
      unit: "EA",
      unitNormalized: "EA",
      material: 24,
      laborHours: 0.4,
      system: "devices",
      action: "install",
      sourceRow: 1,
      raw: "{}",
    } as typeof S.costBookEntries.$inferInsert);
  });
  afterAll(async () => {
    const { db, S, eq, like } = await deps();
    await db
      .delete(S.changeEvents)
      .where(eq(S.changeEvents.scopeKey, `cost_book:set:${setId}`));
    await db.delete(S.cellInputs).where(like(S.cellInputs.rowId, `${setId}:%`));
    await db
      .delete(S.costBookCompanyRates)
      .where(eq(S.costBookCompanyRates.setId, setId));
    await db
      .delete(S.costBookEntries)
      .where(eq(S.costBookEntries.setId, setId));
    await db.delete(S.costBookSets).where(eq(S.costBookSets.id, setId));
  });

  it("server evaluates raw entries (ignoring caller numbers), keeps raw, logs history, refuses stale", async () => {
    session.user = { name: "Alex Example", email: "alex@example.test" };
    const { saveCompanyRate, listCompanyRateHistory } = await import(
      "@/services/db/costBookService"
    );
    const { listTableHistory } = await import("@/services/db/cellEditService");
    const r = await saveCompanyRate({
      data: {
        setId,
        seedKey: "dup_rcpt",
        material: 999, // forged — ignored
        laborHours: 999,
        materialRaw: "20+4.5",
        laborHoursRaw: "0.25+0.15",
        baseVersion: 0,
        requestId: rid(),
        effectiveDate: "2026-01-01",
        reason: "synthetic test",
      },
    });
    expect(r.version).toBe(1);
    const h = await listCompanyRateHistory({
      data: { setId, rateKey: "co:dup_rcpt" },
    });
    expect(h[0]).toMatchObject({
      material: 24.5,
      laborHours: 0.4,
      materialRaw: "20+4.5",
      laborHoursRaw: "0.25+0.15",
    });
    const ev = await listTableHistory({
      data: {
        table: "cost_book_company_rates",
        setId,
        rowId: `${setId}:co:dup_rcpt`,
      },
    });
    expect(ev.events.find((e) => e.field === "material")).toMatchObject({
      actorName: "Alex Example",
      afterRaw: "20+4.5",
      afterValue: { n: 24.5 },
      operation: "create",
    });
    await expect(
      saveCompanyRate({
        data: {
          setId,
          seedKey: "dup_rcpt",
          material: null,
          laborHours: null,
          materialRaw: "30",
          laborHoursRaw: "1",
          baseVersion: 0,
          requestId: rid(),
          effectiveDate: "2026-01-02",
          reason: "stale editor",
        },
      }),
    ).rejects.toThrow(/changed/);
    await expect(
      saveCompanyRate({
        data: {
          setId,
          seedKey: "dup_rcpt",
          material: null,
          laborHours: null,
          materialRaw: "1/0",
          laborHoursRaw: "1",
          baseVersion: 1,
          requestId: rid(),
          effectiveDate: "2026-01-02",
          reason: "bad",
        },
      }),
    ).rejects.toThrow(/Division by zero/);
    const after = await listTableHistory({
      data: { table: "cost_book_company_rates", setId },
    });
    expect(after.total).toBe(2);
  });
});
