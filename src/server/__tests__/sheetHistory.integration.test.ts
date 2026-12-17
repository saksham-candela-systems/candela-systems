// @vitest-environment node
/**
 * Job costing (Estimate) sheet: arithmetic entries + change history through
 * the REAL sheet write and server functions against the live database
 * (opt-in: RUN_DB_TESTS=1). Isolated synthetic projects, deleted afterwards.
 * The signed-in user comes from a mocked platform session; nothing in the
 * request body can choose the actor.
 */
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));
const session = vi.hoisted(() => ({
  user: { name: "Alex Example", email: "Alex@Example.test" } as {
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

type Row = Record<string, unknown> & { id: string };
function sheet(rows: Row[], extra: Record<string, unknown> = {}) {
  return {
    projectName: "Synthetic sheet",
    customer: "Synthetic",
    estimatorName: "",
    estimatorEmail: "",
    address: "1 Test St",
    buildingUnit: "",
    city: "Testville",
    state: "IL",
    postalCode: "",
    country: "United States",
    internalLaborRate: 100,
    estimateMarkups: "[]",
    materialMode: "material_supply",
    incentivesEnabled: false,
    incentiveAmount: 0,
    incentiveProgramName: "",
    energyRatePerKwh: null,
    annualOperatingHours: null,
    incentivePerWatt: null,
    equipmentBudget: 0,
    equipmentBudgetNotes: "",
    dumpsterBudget: 0,
    dumpsterBudgetNotes: "",
    sampleBudget: 0,
    sampleBudgetNotes: "",
    miscCostsBudget: 0,
    miscCostsNotes: "",
    note: "",
    columns: [],
    rows,
    additionalItems: [],
    attachedFiles: [],
    ...extra,
  };
}
const line = (over: Partial<Row> = {}): Row => ({
  id: "r1",
  tab: "electrical",
  description: "Duplex receptacle",
  ledRetrofit: "",
  qty: 1,
  unit: "EA",
  laborMinutes: 24,
  materialCost: 24,
  markupPct: 0,
  miscCost: 0,
  incentivePerFixture: 0,
  wattsBefore: null,
  wattsAfter: null,
  recyclingCost: 0,
  notes: "",
  customFields: {},
  ...over,
});

d("live DB: job costing sheet arithmetic + history", () => {
  let projectId = 0;
  let otherId = 0;
  async function deps() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  const ws = () => import("@/services/db/sheetWriteService");
  const hist = async (pid: number, extra: Record<string, unknown> = {}) =>
    (await import("@/services/db/cellEditService")).listTableHistory({
      data: { table: "estimate_rows", projectId: pid, ...extra },
    });
  const project = async () => {
    const { db, S, eq } = await deps();
    const [p] = await db
      .select()
      .from(S.projects)
      .where(eq(S.projects.id, projectId));
    return p;
  };
  const stored = async () => JSON.parse((await project()).intakeSnapshot ?? "");
  const actor = async () => {
    const { viewerActor } = await ws();
    return viewerActor(session.user ?? {});
  };
  const save = async (
    rows: Row[],
    extra: Record<string, unknown> = {},
    opts: { requestId?: string; base?: number | null } = {},
  ) => {
    const { applySheetOpsToProject } = await ws();
    const p = await project();
    return applySheetOpsToProject({
      projectId,
      ops: [],
      replaceSheet: sheet(rows, extra) as never,
      baseRevision: opts.base === undefined ? p.sheetRevision : opts.base,
      source: "form",
      userName: session.user?.name ?? null,
      actor: await actor(),
      requestId: opts.requestId ?? rid(),
    });
  };
  const lineQty = async () => {
    const { db, S, eq } = await deps();
    const q = await db
      .select()
      .from(S.lineItems)
      .innerJoin(S.quotes, eq(S.quotes.id, S.lineItems.quoteId))
      .where(eq(S.quotes.projectId, projectId));
    return q.map((r) => Number(r.line_items.qty));
  };

  beforeAll(async () => {
    const { db, S } = await deps();
    const mk = async (name: string) => {
      const snap = sheet([line()]);
      const [p] = await db
        .insert(S.projects)
        .values({
          referenceCode: `SHTEST-${Date.now()}-${name}`,
          name: `Synthetic ${name}`,
          customer: "Synthetic",
          address: "1 Test St",
          city: "Testville",
          intakeSnapshot: JSON.stringify(snap),
          intakeSnapshotVersion: 4,
          sheetRevision: 0,
          projectedRevision: 0,
        } as typeof S.projects.$inferInsert)
        .returning({ id: S.projects.id });
      await db.insert(S.quotes).values({
        projectId: p.id,
        quoteNumber: `Q-ITEST-${p.id}`,
      } as typeof S.quotes.$inferInsert);
      return p.id;
    };
    projectId = await mk("A");
    otherId = await mk("B");
  });

  afterAll(async () => {
    const { db, S, inArray } = await deps();
    const ids = [projectId, otherId];
    await db
      .delete(S.changeEvents)
      .where(inArray(S.changeEvents.projectId, ids));
    const qs = await db
      .select({ id: S.quotes.id })
      .from(S.quotes)
      .where(inArray(S.quotes.projectId, ids));
    const qids = qs.map((q) => q.id);
    if (qids.length) {
      await db.delete(S.lineItems).where(inArray(S.lineItems.quoteId, qids));
      await db
        .delete(S.quoteAuditLog)
        .where(inArray(S.quoteAuditLog.quoteId, qids));
      await db
        .delete(S.quoteSnapshots)
        .where(inArray(S.quoteSnapshots.quoteId, qids))
        .catch(() => undefined);
      await db.delete(S.quotes).where(inArray(S.quotes.id, qids));
    }
    await db.delete(S.projects).where(inArray(S.projects.id, ids));
  });

  it("A. 1+1 keeps its text; the stored and priced quantity is 2 (forged 99 ignored)", async () => {
    await save([line({ qty: 99, cellInputs: { qty: "1+1" } })]);
    const s = await stored();
    expect(s.rows[0].qty).toBe(2);
    expect(s.rows[0].cellInputs).toEqual({ qty: "1+1" });
    expect(await lineQty()).toEqual([2]);
    const h = await hist(projectId, { field: "qty" });
    expect(h.events[0]).toMatchObject({
      actorKind: "user",
      actorId: "alex@example.test",
      actorName: "Alex Example",
      beforeRaw: "1",
      afterRaw: "1+1",
      beforeValue: { n: 1 },
      afterValue: { n: 2 },
      rowLabel: "Duplex receptacle",
    });
  });

  it("B. 1+1 → 2+3 logs both; literal 2 → 1+1 logs a raw-only change; a no-op logs nothing", async () => {
    await save([line({ qty: 5, cellInputs: { qty: "2+3" } })]);
    let h = await hist(projectId, { field: "qty" });
    expect(h.events[0]).toMatchObject({
      beforeRaw: "1+1",
      afterRaw: "2+3",
      beforeValue: { n: 2 },
      afterValue: { n: 5 },
    });
    await save([line({ qty: 2 })]);
    await save([line({ qty: 2, cellInputs: { qty: "1+1" } })]);
    h = await hist(projectId, { field: "qty" });
    expect(h.events[0]).toMatchObject({
      beforeRaw: "2",
      afterRaw: "1+1",
      beforeValue: { n: 2 },
      afterValue: { n: 2 },
    });
    const before = h.total;
    await save([line({ qty: 2, cellInputs: { qty: "1+1" } })]);
    expect((await hist(projectId, { field: "qty" })).total).toBe(before);
  });

  it("C. hours convert once; markup 10+5 = 15%; labour rate 80+5 = $85; 0.1+0.2 = 0.3", async () => {
    await save(
      [
        line({
          qty: 2,
          cellInputs: {
            qty: "1+1",
            unitHours: "0.25+0.25",
            matUnit: "0.1+0.2",
          },
        }),
      ],
      {
        estimateInputs: { laborRate: "80+5" },
        estimateMarkups: JSON.stringify([
          {
            id: "mk1",
            tab: "electrical",
            kind: "overhead",
            label: "Overhead",
            basis: "subtotal",
            pct: 1,
            pctRaw: "10+5",
          },
        ]),
      },
    );
    const s = await stored();
    expect(s.rows[0].laborMinutes).toBe(30);
    expect(s.rows[0].materialCost).toBe(0.3);
    expect(s.internalLaborRate).toBe(85);
    expect(JSON.parse(s.estimateMarkups)[0]).toMatchObject({
      pct: 15,
      pctRaw: "10+5",
    });
    const p = await project();
    expect(Number(p.internalLaborRate)).toBe(85);
    const h = await hist(projectId);
    const fields = h.events.map((e) => e.field);
    expect(fields).toEqual(
      expect.arrayContaining(["unitHours", "matUnit", "laborRate", "pct"]),
    );
  });

  it("D. invalid / executable input persists nothing and logs nothing", async () => {
    const rev = (await project()).sheetRevision;
    const total = (await hist(projectId)).total;
    for (const bad of [
      "1+",
      "1/0",
      "alert(1)",
      "Math.max(1)",
      "A1+1",
      `${"(".repeat(40)}1${")".repeat(40)}`,
      "9".repeat(30),
    ]) {
      await expect(save([line({ cellInputs: { qty: bad } })])).rejects.toThrow(
        /Nothing was saved/,
      );
    }
    expect((await project()).sheetRevision).toBe(rev);
    expect((await hist(projectId)).total).toBe(total);
  });

  it("E. a stale editor is refused; a retried request is applied once", async () => {
    const p = await project();
    await expect(
      save([line({ qty: 7 })], {}, { base: p.sheetRevision - 1 }),
    ).rejects.toThrow();
    const id = rid();
    const a = await save(
      [line({ qty: 4, cellInputs: { qty: "2*2" } })],
      {},
      {
        requestId: id,
      },
    );
    const b = await save(
      [line({ qty: 4, cellInputs: { qty: "2*2" } })],
      {},
      {
        requestId: id,
        base: null,
      },
    );
    const afterA = (await hist(projectId)).total;
    expect(b.duplicate).toBe(true);
    expect(b.sheetRevision).toBe(a.sheetRevision);
    const again = await save(
      [line({ qty: 4, cellInputs: { qty: "2*2" } })],
      {},
      {
        requestId: id,
        base: null,
      },
    );
    expect(again.duplicate).toBe(true);
    expect((await hist(projectId)).total).toBe(afterA);
  });

  it("E2. two users from the same revision: second is refused, actor stays the winner", async () => {
    const base = (await project()).sheetRevision;
    session.user = { name: "Blair Second", email: "blair@example.test" };
    await save([line({ qty: 6, cellInputs: { qty: "3+3" } })], {}, { base });
    session.user = { name: "Alex Example", email: "Alex@Example.test" };
    await expect(
      save([line({ qty: 8, cellInputs: { qty: "4+4" } })], {}, { base }),
    ).rejects.toThrow(/Blair Second|changed/i);
    const h = await hist(projectId, { field: "qty" });
    expect(h.events[0]).toMatchObject({
      actorName: "Blair Second",
      afterRaw: "3+3",
    });
    expect((await stored()).rows[0].qty).toBe(6);
  });

  it("F. quote-page op edit via the real handler: session actor; client userName ignored; raw dropped", async () => {
    const { applySheetOpsFromClient } = await ws();
    await applySheetOpsFromClient({
      data: {
        projectId,
        ops: [{ type: "set_row_field", rowId: "r1", field: "qty", value: 9 }],
        userName: "Mallory Forged",
        requestId: rid(),
      } as never,
    });
    const s = await stored();
    expect(s.rows[0].qty).toBe(9);
    expect(s.rows[0].cellInputs?.qty).toBeUndefined();
    const h = await hist(projectId, { field: "qty" });
    expect(h.events[0]).toMatchObject({
      actorName: "Alex Example",
      beforeRaw: "3+3",
      afterRaw: "9",
    });
    expect(JSON.stringify(h)).not.toContain("Mallory");
    // Text field + filters + pagination.
    await save([line({ qty: 9, description: "Duplex receptacle 20A" })]);
    const t = await hist(projectId, { field: "description" });
    expect(t.events[0]).toMatchObject({
      beforeValue: { s: "Duplex receptacle" },
      afterValue: { s: "Duplex receptacle 20A" },
    });
    const pg = await hist(projectId, { pageSize: 5, page: 2 });
    expect(pg.page).toBe(2);
    expect(pg.events.length).toBeGreaterThan(0);
    expect(
      (await hist(projectId, { actorId: "blair@example.test" })).events.every(
        (e) => e.actorName === "Blair Second",
      ),
    ).toBe(true);
  });

  it("G. deleted rows stay intelligible; other projects see nothing; signed-out cannot write", async () => {
    await save([
      line({ qty: 9, description: "Duplex receptacle 20A" }),
      line({ id: "r2", description: "Data outlet", qty: 3 }),
    ]);
    await save([line({ qty: 9, description: "Duplex receptacle 20A" })]);
    const del = await hist(projectId, { rowId: "r2" });
    const ops = del.events.map((e) => e.operation);
    expect(ops[0]).toBe("delete");
    expect(ops).toContain("create");
    expect(del.events[0].rowLabel).toBe("Data outlet");
    const other = await hist(otherId);
    expect(other.total).toBe(0);
    expect(other.events).toEqual([]);
    session.user = null;
    const { applySheetOpsFromClient } = await ws();
    await expect(
      applySheetOpsFromClient({
        data: {
          projectId,
          ops: [{ type: "set_row_field", rowId: "r1", field: "qty", value: 1 }],
        } as never,
      }),
    ).rejects.toThrow(/signed in/);
    await expect(hist(projectId)).rejects.toThrow(/signed in/);
    session.user = { name: "Alex Example", email: "Alex@Example.test" };
  });

  it("H. system writes are attributed to their source, not the last person", async () => {
    const { applySheetOpsToProject } = await ws();
    await applySheetOpsToProject({
      projectId,
      ops: [
        {
          type: "set_row_field",
          rowId: "r1",
          field: "qty",
          value: 10,
        } as never,
      ],
      source: "system",
      description: "Drawing import job 42",
    });
    const h = await hist(projectId, { field: "qty" });
    expect(h.events[0]).toMatchObject({
      actorKind: "system",
      actorName: null,
      sourceRef: "Drawing import job 42",
    });
  });
});
