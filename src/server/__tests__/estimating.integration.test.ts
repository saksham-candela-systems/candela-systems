// @vitest-environment node
/**
 * Estimating policy through the REAL server functions against the live DB
 * (opt-in: RUN_DB_TESTS=1): save/reload/recalculate, session-stamped
 * confirmations, revision guard, history, issued snapshots that later edits
 * do not change, and project isolation. Synthetic project, deleted after.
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

const bid = {
  builtAt: "2026-12-17",
  header: {
    projectName: "Synthetic",
    client: null,
    bidDate: null,
    addendaReviewed: null,
    preparedDate: "2026-12-17",
    sources: {},
  },
  prefixesFound: ["AMS"],
  index: [
    {
      sheet: "AMS-E101",
      building: "AMS",
      title: "Power",
      discipline: "E",
      trade: "electrical",
      issue: "BID",
      fileName: "x.pdf",
      page: 1,
      status: "current",
      supersededBy: null,
    },
  ],
  unreadable: [],
  specSections: [],
  lines: [
    {
      id: "L1",
      trade: "electrical",
      csi: "262726",
      csiTitle: "Wiring devices",
      csiFromSpecs: false,
      scope: "new",
      code: null,
      description: "Furnish & Install Duplex receptacle",
      unit: "EA",
      perSheet: {},
      qty: 1,
      dwg: "AMS-E101",
      details: "",
      scheduleQty: null,
      scheduleSource: null,
      materialRate: 1000,
      laborHours: 10,
      rateSource: "synthetic",
      notes: [],
      building: "AMS",
      viewScope: "BASE",
      category: "wiring_device",
    },
  ],
  alternates: [],
  allowances: [],
  checks: [],
  openItems: [],
  mismatches: [],
};

d("live DB: estimating policy (real handlers)", () => {
  let projectId = 0;
  let otherId = 0;
  let takeoffId = 0;
  async function deps() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  const svc = () => import("@/services/db/estimatingService");
  const get = async (pid = projectId) =>
    (await svc()).getEstimating({ data: { projectId: pid, takeoffId } });
  const policy = async (id: "candela" | "shaker", forged?: string) => {
    const { policyFromPreset } = await import("@/lib/estimating/policy");
    const p = policyFromPreset(id);
    p.wage = {
      ...p.wage,
      value: 100,
      raw: "50*2",
      confirmed: true,
      source: "project override",
      confirmedBy: forged ?? null,
    };
    p.bond.required = true;
    return p;
  };

  beforeAll(async () => {
    const { db, S } = await deps();
    const mk = async (n: string) => {
      const [p] = await db
        .insert(S.projects)
        .values({
          referenceCode: `ESTTEST-${Date.now()}-${n}`,
          name: `Synthetic ${n}`,
          customer: "Synthetic",
          address: "1 Test St",
          city: "Testville",
        } as typeof S.projects.$inferInsert)
        .returning({ id: S.projects.id });
      return p.id;
    };
    projectId = await mk("A");
    otherId = await mk("B");
    const { applySettingsPatch, defaultTakeoffSettings } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const settings = applySettingsPatch(
      defaultTakeoffSettings(),
      {
        values: {
          allowance: 0,
          mobilization: 0,
          subcontracts: 0,
          bidSecurity: 0,
        },
      },
      "seed",
    );
    const [t] = await db
      .insert(S.lightingTakeoffs)
      .values({
        projectId,
        status: "ready",
        settings: JSON.stringify(settings),
        result: JSON.stringify({ bid }),
      } as typeof S.lightingTakeoffs.$inferInsert)
      .returning({ id: S.lightingTakeoffs.id });
    takeoffId = t.id;
  });
  afterAll(async () => {
    const { db, S, inArray, eq } = await deps();
    await db
      .delete(S.changeEvents)
      .where(eq(S.changeEvents.scopeKey, `estimating:takeoff:${takeoffId}`));
    await db
      .delete(S.editRevisions)
      .where(eq(S.editRevisions.rowId, `lt:${takeoffId}`));
    await db
      .delete(S.projects)
      .where(inArray(S.projects.id, [projectId, otherId]));
  });

  it("old estimate without a policy keeps legacy semantics", async () => {
    const g = await get();
    expect(g.config.policy).toBeNull();
    expect(g.revision).toBe(0);
    expect(g.prepared?.trace).toBeNull();
  });

  it("A/G. save Candela → reload: trace 2886.45 = summary; raw wage kept; confirmation stamped by session", async () => {
    const res = await (await svc()).saveEstimating({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        baseRevision: 0,
        config: {
          ...(await get()).config,
          policy: await policy("candela", "Mallory Forged"),
        },
      },
    });
    expect(res.status).toBe("saved");
    const g = await get();
    expect(g.revision).toBe(1);
    expect(g.config.policy?.wage.raw).toBe("50*2");
    expect(g.config.policy?.wage.confirmedBy).toBe("Alex Example");
    expect(g.prepared?.trace?.total).toBe(2886.45);
    expect(g.prepared?.summary.baseBid).toBe(2886.45);
  });

  it("E. a stale editor is refused", async () => {
    const g = await get();
    await expect(
      (await svc()).saveEstimating({
        data: {
          projectId,
          takeoffId,
          requestId: rid(),
          baseRevision: 0,
          config: {
            ...g.config,
            policy: {
              ...g.config.policy,
              overhead: { rate: 0.3, base: "labor" },
            },
          },
        },
      }),
    ).rejects.toThrow(/changed by/);
  });

  it("history records the policy fields with the session actor", async () => {
    const { listTableHistory } = await import("@/services/db/cellEditService");
    const h = await listTableHistory({
      data: { table: "estimating_config", projectId, takeoffId },
    });
    expect(h.total).toBeGreaterThan(5);
    expect(h.events.every((e) => e.actorName === "Alex Example")).toBe(true);
    const oh = await listTableHistory({
      data: {
        table: "estimating_config",
        projectId,
        takeoffId,
        field: "policy.overhead.rate",
      },
    });
    expect(oh.events[0]).toMatchObject({
      beforeRaw: null,
      afterRaw: "0.2848",
      afterValue: { n: 0.2848 },
    });
    await expect(
      listTableHistory({
        data: { table: "estimating_config", projectId: otherId, takeoffId },
      }),
    ).rejects.toThrow(/another project/);
  });

  it("G. issued snapshot is frozen; later Shaker save changes only the draft", async () => {
    const s = await (await svc()).issueEstimateSnapshot({
      data: { projectId, takeoffId, requestId: rid(), label: "Bid issue 1" },
    });
    expect(s.baseBid).toBe(2886.45);
    const g = await get();
    await (await svc()).saveEstimating({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        baseRevision: g.revision,
        config: { ...g.config, policy: await policy("shaker") },
      },
    });
    const after = await get();
    expect(after.prepared?.summary.baseBid).toBe(2990.1);
    expect(after.snapshots[0].baseBid).toBe(2886.45);
    const { db, S, eq } = await deps();
    const [snap] = await db
      .select()
      .from(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.id, s.id));
    const { summarizeEstimate } = await import("@/lib/takeoff/est/workbook");
    expect(
      summarizeEstimate(JSON.parse(snap.lines), JSON.parse(snap.settings))
        .baseBid,
    ).toBe(2886.45);
  });

  it("B/C via the service: enabling rules changes hours idempotently; disabling restores", async () => {
    const g = await get();
    const rules = g.config.rules.map((r) =>
      r.id === "temp_power" ? { ...r, state: "enabled" as const } : r,
    );
    await (await svc()).saveEstimating({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        baseRevision: g.revision,
        config: { ...g.config, rules },
      },
    });
    const on = await get();
    const H = on.prepared?.trace?.steps.find((x) => x.key === "H")?.amount;
    expect(H).toBe(45); // 10 h + max(3% × 10, 35)
    const again = await get();
    expect(
      again.prepared?.trace?.steps.find((x) => x.key === "H")?.amount,
    ).toBe(45);
    await (await svc()).saveEstimating({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        baseRevision: on.revision,
        config: { ...on.config, rules: g.config.rules },
      },
    });
    expect(
      (await get()).prepared?.trace?.steps.find((x) => x.key === "H")?.amount,
    ).toBe(10);
  });

  it("validation and access", async () => {
    const g = await get();
    await expect(
      (await svc()).saveEstimating({
        data: {
          projectId,
          takeoffId,
          requestId: rid(),
          baseRevision: g.revision,
          config: {
            ...g.config,
            rules: [{ id: "temp_power", state: "replaced" }],
          },
        },
      }),
    ).rejects.toThrow(/reason/);
    await expect(get(otherId)).rejects.toThrow(/another project/);
    session.user = null;
    await expect(get()).rejects.toThrow(/signed in/);
    session.user = { name: "Alex Example", email: "alex@example.test" };
  });
});
