// @vitest-environment node
/**
 * Live-database checks for the Postgres job store and the cost-book import.
 * Opt-in: RUN_DB_TESTS=1 with DATABASE_URL in .env.local. Uses its own job
 * rows (cleaned up afterwards); the Lumen import is the real idempotent
 * importer and never selects the set for any project.
 */
import { config } from "dotenv";
import { afterAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));

const enabled = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const d = enabled ? describe : describe.skip;

d("live DB: job leases", () => {
  const key = `itest:${Date.now()}`;
  afterAll(async () => {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const { like } = await import("drizzle-orm");
    await (await getDb())
      .delete(S.backgroundJobs)
      .where(like(S.backgroundJobs.idempotencyKey, `${key}%`));
  });

  it("enqueue is idempotent and only one of many concurrent claims wins", async () => {
    const { enqueueJob, dbJobStore } = await import("@/server/jobs/dbStore");
    const a = await enqueueJob({
      kind: "general",
      targetId: -987654,
      projectId: null,
      idempotencyKey: key,
      createdBy: "itest",
    });
    const b = await enqueueJob({
      kind: "general",
      targetId: -987654,
      projectId: null,
      idempotencyKey: key,
      createdBy: "itest",
    });
    expect(b.id).toBe(a.id);
    const claims = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        dbJobStore.claim(`c${i}`, 30_000, a.id),
      ),
    );
    const winners = claims.filter(Boolean);
    expect(winners).toHaveLength(1);
    const owner = winners[0]?.leaseOwner as string;
    expect(await dbJobStore.heartbeat(a.id, "intruder", 30_000)).toBe(false);
    expect(
      await dbJobStore.completeStep(a.id, "intruder", {
        done: true,
        message: "x",
      }),
    ).toBe(false);
    expect(
      await dbJobStore.completeStep(a.id, owner, {
        done: false,
        message: "step 1",
      }),
    ).toBe(true);
    const again = await dbJobStore.claim("c-next", 30_000, a.id);
    expect(again?.stepsDone).toBe(1);
    await dbJobStore.fail(a.id, "c-next", {
      kind: "configuration",
      message: "AI key missing",
      retryAt: null,
    });
    const resumed = await enqueueJob({
      kind: "general",
      targetId: -987654,
      projectId: null,
      idempotencyKey: key,
      createdBy: "itest",
      resume: true,
    });
    expect(resumed.status).toBe("queued");
    expect(resumed.stepsDone).toBe(1);
  });

  it("guarded writes apply only while the lease is held (same transaction)", async () => {
    const { enqueueJob, dbJobStore } = await import("@/server/jobs/dbStore");
    const { LeaseLostError } = await import("@/server/jobs/core");
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const job = await enqueueJob({
      kind: "general",
      targetId: -987655,
      projectId: null,
      idempotencyKey: `${key}:guard`,
      createdBy: "itest",
    });
    const mine = await dbJobStore.claim("g-owner", 30_000, job.id);
    expect(mine).not.toBeNull();
    const msg = (m: string) =>
      db
        .update(S.backgroundJobs)
        .set({ lastMessage: m })
        .where(eq(S.backgroundJobs.id, job.id));
    await dbJobStore.guard(job.id, "g-owner", msg("owner write"));
    await expect(
      dbJobStore.guard(job.id, "stale", msg("stale write")),
    ).rejects.toBeInstanceOf(LeaseLostError);
    const [row] = await db
      .select()
      .from(S.backgroundJobs)
      .where(eq(S.backgroundJobs.id, job.id));
    expect(row.lastMessage).toBe("owner write");
  });
});

d("live DB: Lumen starter import", () => {
  it("imports 156 rows once; re-import creates nothing; projects untouched", async () => {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const { count, eq } = await import("drizzle-orm");
    const db = await getDb();
    const [{ n: selBefore }] = await db
      .select({ n: count() })
      .from(S.projectCostBooks);
    const { ensureLumenStarter, loadCostBook } = await import(
      "@/server/costBook/store"
    );
    const first = await ensureLumenStarter("itest");
    const second = await ensureLumenStarter("itest");
    expect(first.created + first.unchanged).toBe(156);
    expect(second.created).toBe(0);
    expect(second.unchanged).toBe(156);
    expect(second.conflicts).toEqual([]);
    const { entries, set } = await loadCostBook(second.setId);
    expect(set.code).toBe("lumen-historical-v1");
    expect(set.sourceSha256).toBe(
      "e1672633515b54d358517645c45f5a2bb2d0b9d52862435e74b89f28fbc2d21d",
    );
    expect(entries).toHaveLength(156);
    const fa = entries.find((e) => e.key === "fa_panel");
    expect(fa?.budgetEquipment).toBe(0);
    expect(
      entries.find((e) => e.key === "light_fixture")?.budgetEquipment,
    ).toBeNull();
    expect(entries.find((e) => e.key === "demo_light_fixture")).toMatchObject({
      material: 1,
      laborHours: 0.45,
    });
    const [{ n: rows }] = await db
      .select({ n: count() })
      .from(S.costBookEntries)
      .where(eq(S.costBookEntries.setId, second.setId));
    expect(Number(rows)).toBe(156);
    const [{ n: selAfter }] = await db
      .select({ n: count() })
      .from(S.projectCostBooks);
    expect(selAfter).toBe(selBefore);
  });
});

d(
  "live DB: company rates never rewrite a persisted takeoff result (isolated synthetic project)",
  () => {
    it("custom + project override are picked up on repricing only; stored result unchanged", async () => {
      const { getDb } = await import("@/lib/db");
      const S = await import("@/server/db/schema");
      const { eq, and, like } = await import("drizzle-orm");
      const db = await getDb();
      const store = await import("@/server/costBook/store");
      const R = await import("@/lib/costBook/resolve");
      const { applyCostBookRates } = await import("@/lib/takeoff/bid/pricing");
      const { setId } = await store.ensureLumenStarter("itest");
      const tag = `itest-2b-${Date.now()}`;
      const [project] = await db
        .insert(S.projects)
        .values({
          referenceCode: tag,
          name: `ZZ synthetic ${tag}`,
          customer: "test",
          address: "x",
          city: "x",
        })
        .returning();
      try {
        await db
          .insert(S.projectCostBooks)
          .values({ projectId: project.id, setId, selectedBy: "itest" });
        const line = {
          id: "l1",
          trade: "electrical",
          csi: "",
          csiTitle: "",
          csiFromSpecs: false,
          scope: "remove",
          code: "F1",
          description: "Remove Existing LED Troffer",
          unit: "EA",
          perSheet: { "AMS-E101": 4 },
          qty: 4,
          dwg: "AMS-E101",
          details: "",
          scheduleQty: null,
          scheduleSource: null,
          materialRate: null,
          laborHours: null,
          rateSource: null,
          notes: [],
          building: "AMS",
          category: "lighting_fixture",
        } as never;
        const price = async () => {
          const b = await store.projectCostBook(project.id);
          if (!b) throw new Error("not selected");
          return applyCostBookRates(
            [line],
            {
              entries: b.entries,
              company: b.company,
              setCode: b.set.code,
              projectId: project.id,
            },
            R,
          );
        };
        const issued = await price();
        expect(issued[0].laborHours).toBe(0.45);
        const resultJson = JSON.stringify({ bid: { lines: issued } });
        const [tk] = await db
          .insert(S.lightingTakeoffs)
          .values({
            projectId: project.id,
            status: "ready",
            settings: "{}",
            result: resultJson,
          })
          .returning();
        // Estimator saves a project-only override and a custom entry.
        await store.saveCompanyRateVersion(
          {
            setId,
            seedKey: "demo_light_fixture",
            material: 0,
            laborHours: 0.6,
            effectiveDate: "2026-01-01",
            reason: "itest crew data",
            projectId: project.id,
          },
          "itest",
        );
        await store.saveCompanyRateVersion(
          {
            setId,
            seedKey: null,
            customKey: `${tag}-robot`,
            description: "Robot Controller Installation",
            unit: "EA",
            system: "electrical",
            action: "install",
            material: 123,
            laborHours: 2,
            effectiveDate: "2026-01-01",
            reason: "itest",
            projectId: project.id,
          },
          "itest",
        );
        const [after] = await db
          .select()
          .from(S.lightingTakeoffs)
          .where(eq(S.lightingTakeoffs.id, tk.id));
        expect(after.result).toBe(resultJson); // persisted/issued result untouched
        const repriced = await price();
        expect(repriced[0].laborHours).toBe(0.6);
        expect(repriced[0].materialRate).toBe(0);
        expect(repriced[0].costRef?.ref).toMatch(
          /\+co:demo_light_fixture#p\d+@v1$/,
        );
        const b = await store.projectCostBook(project.id);
        const robot = R.resolveRate(
          {
            unit: "EA",
            system: "electrical",
            action: "install",
            description: "Robot Controller Installation",
            projectId: project.id,
          },
          b?.entries ?? [],
          b?.company ?? [],
        );
        expect(robot.material).toBe(123);
        // Another project does not see project-only rates.
        const other = R.resolveRate(
          {
            unit: "EA",
            system: "electrical",
            action: "install",
            description: "Robot Controller Installation",
            projectId: project.id + 100000,
          },
          b?.entries ?? [],
          b?.company ?? [],
        );
        expect(other.status).toBe("missing");
        await db
          .delete(S.lightingTakeoffs)
          .where(eq(S.lightingTakeoffs.id, tk.id));
      } finally {
        await db
          .delete(S.costBookCompanyRates)
          .where(
            and(
              eq(S.costBookCompanyRates.setId, setId),
              eq(S.costBookCompanyRates.projectId, project.id),
            ),
          );
        await db
          .delete(S.costBookCompanyRates)
          .where(like(S.costBookCompanyRates.rateKey, `custom:${tag}%`));
        await db
          .delete(S.projectCostBooks)
          .where(eq(S.projectCostBooks.projectId, project.id));
        await db.delete(S.projects).where(eq(S.projects.id, project.id));
      }
      const [{ n }] = await db
        .select({ n: (await import("drizzle-orm")).count() })
        .from(S.costBookEntries)
        .where(eq(S.costBookEntries.setId, setId));
      expect(Number(n)).toBe(156);
    });
  },
);
