// @vitest-environment node
import { config } from "dotenv";
import { expect, it, vi } from "vitest";
config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));
const ID = Number(process.env.REAL_TAKEOFF ?? 88);
it.skipIf(process.env.RUN_REAL !== "1")("dry triage plan (no AI)", async () => {
  const pkg = await import("@/server/takeoff/lightingPackage");
  const { buildLightingResult } = await import("@/lib/takeoff/lighting/build");
  const { systemsOnPage } = await import("@/lib/takeoff/evidence/scope");
  const { loadSystemScope } = await import("@/server/systemScope");
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, ID));
  const pages = await pkg.loadPages(ID);
  const files = JSON.parse(run.files);
  const t0 = performance.now();
  const prov = buildLightingResult({
    files,
    pages: structuredClone(pages),
    projectName: null,
  });
  const tb = performance.now() - t0;
  const scope = await loadSystemScope(run.projectId);
  const all = pkg.deviceTriageAll(prov, pages, scope, systemsOnPage);
  const by: Record<string, string[]> = {};
  for (const t of all) {
    by[t.triage.disposition] ??= [];
    by[t.triage.disposition].push(
      `${t.s.sheet}[${t.systems.join(",")}] ${t.triage.reason}`,
    );
  }
  const plan = await pkg.planReading(
    ID,
    { ...run, status: "trades" },
    files,
    pages,
  );
  console.log(
    JSON.stringify(
      {
        scope,
        buildMs: Math.round(tb),
        counts: Object.fromEntries(
          Object.entries(by).map(([k, v]) => [k, v.length]),
        ),
        plan,
      },
      null,
      1,
    ),
  );
  for (const [k, v] of Object.entries(by))
    console.log(k, "\n  " + v.join("\n  "));
  expect(all.length).toBeGreaterThan(0);
});
