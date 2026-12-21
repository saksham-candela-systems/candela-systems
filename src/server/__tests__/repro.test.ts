// @vitest-environment node
import { config } from "dotenv";
import { it, vi } from "vitest";
config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));
it.skipIf(process.env.RUN_REAL !== "1")(
  "repro",
  async () => {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const [r] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, 92));
    console.log("STATE", r.status, r.resumeStatus);
    await db
      .update(S.lightingTakeoffs)
      .set({ status: r.resumeStatus ?? r.status })
      .where(eq(S.lightingTakeoffs.id, 92));
    const { advanceLightingTakeoff } = await import(
      "@/server/takeoff/lightingPackage"
    );
    try {
      console.log(
        "RESULT",
        await advanceLightingTakeoff(92, { throwOnError: true }),
      );
    } catch (e) {
      console.log("STACK", e instanceof Error ? e.stack : e);
    } finally {
      await db
        .update(S.lightingTakeoffs)
        .set({ status: r.status })
        .where(eq(S.lightingTakeoffs.id, 92));
    }
  },
  600_000,
);
