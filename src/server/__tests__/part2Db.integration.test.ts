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
