// @vitest-environment node
/**
 * Company knowledge / supplier list / company defaults through the REAL
 * server functions against the live DB (opt-in: RUN_DB_TESTS=1). Imported
 * source records are real data and are left in place; only rows this test
 * creates (a practice version, a synthetic project) are removed, and any
 * value temporarily changed on a seed record is restored.
 */
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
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
const ALEX = { name: "Alex Example", email: "alex@example.test" };
const BLAIR = { name: "Blair Example", email: "blair@example.test" };

d("company knowledge, suppliers and defaults (live DB)", () => {
  async function deps() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  const kn = () => import("@/services/db/companyKnowledgeService");
  const sup = () => import("@/services/db/companySupplierService");
  const def = () => import("@/services/db/companyDefaultsService");
  const practiceRequests: string[] = [];
  let projectId = 0;
  let takeoffId = 0;

  beforeAll(async () => {
    session.user = ALEX;
    const { db, S } = await deps();
    const [p] = await db
      .insert(S.projects)
      .values({
        referenceCode: `COMPANYTEST-${Date.now()}`,
        name: "SYNTHETIC company defaults",
        customer: "Synthetic",
        address: "1 Test St",
        city: "Testville",
      } as typeof S.projects.$inferInsert)
      .returning({ id: S.projects.id });
    projectId = p.id;
    const { defaultTakeoffSettings } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const [t] = await db
      .insert(S.lightingTakeoffs)
      .values({
        projectId,
        status: "ready",
        settings: JSON.stringify(defaultTakeoffSettings()),
        result: JSON.stringify({}),
      } as typeof S.lightingTakeoffs.$inferInsert)
      .returning({ id: S.lightingTakeoffs.id });
    takeoffId = t.id;
  });

  afterAll(async () => {
    const { db, S, eq, inArray } = await deps();
    if (practiceRequests.length)
      await db
        .delete(S.companyPractices)
        .where(inArray(S.companyPractices.requestId, practiceRequests));
    if (takeoffId)
      await db
        .delete(S.lightingTakeoffs)
        .where(eq(S.lightingTakeoffs.id, takeoffId));
    if (projectId)
      await db.delete(S.projects).where(eq(S.projects.id, projectId));
  });

  it("imports the 25 learnings once; rerun adds nothing", async () => {
    const a = await (await kn()).getCompanyKnowledge();
    const b = await (await kn()).getCompanyKnowledge();
    expect(a.items).toHaveLength(25);
    expect(a.sections).toHaveLength(5);
    expect(a.source.calls).toHaveLength(3);
    expect(b.items.map((i) => i.externalId)).toEqual(
      a.items.map((i) => i.externalId),
    );
    const { db, S, eq, and } = await deps();
    const imports = await db
      .select()
      .from(S.companySourceImports)
      .where(
        and(
          eq(S.companySourceImports.kind, "learnings"),
          eq(S.companySourceImports.sha256, a.source.sha256),
        ),
      );
    expect(imports).toHaveLength(1);
    const items = await db
      .select()
      .from(S.companyKnowledgeItems)
      .where(eq(S.companyKnowledgeItems.importId, imports[0].id));
    expect(items).toHaveLength(25);
    for (const i of b.items)
      expect(i.versions.filter((v) => v.version === 1)).toHaveLength(1);
    const addenda = b.items.find((i) => i.externalId === "addenda");
    expect(addenda?.versions[0].explanation).toMatch(/title alone is unsafe/);
    const labor = b.items.find((i) => i.externalId === "labor-rate");
    expect(labor?.effective[0].requiresConfirmation).toBe(true);
  });

  it("appends an audited practice version; stale and duplicate are safe", async () => {
    const k = await kn();
    const item = (await k.getCompanyKnowledge()).items.find(
      (i) => i.externalId === "loss",
    );
    const base = item?.versions.at(-1)?.version ?? 0;
    const requestId = rid();
    practiceRequests.push(requestId);
    const input = {
      requestId,
      knowledgeExternalId: "loss",
      baseVersion: base,
      status: "background" as const,
      verificationScope: "SYNTHETIC test",
      location: "—",
      explanation: "SYNTHETIC test version",
      linkPath: null,
      effectiveDate: "2026-12-18",
      owner: null,
      reviewer: null,
      reason: "integration test",
    };
    await expect(
      k.addPracticeVersion({ data: { ...input, reason: " " } }),
    ).rejects.toThrow(/reason/i);
    const r = await k.addPracticeVersion({ data: input });
    expect(r).toEqual({ status: "saved", version: base + 1 });
    expect(await k.addPracticeVersion({ data: input })).toEqual({
      status: "duplicate",
      version: base + 1,
    });
    session.user = BLAIR;
    const r2 = rid();
    practiceRequests.push(r2);
    await expect(
      k.addPracticeVersion({ data: { ...input, requestId: r2 } }),
    ).rejects.toThrow(/changed/);
    session.user = ALEX;
    const { db, S, eq } = await deps();
    const [row] = await db
      .select()
      .from(S.companyPractices)
      .where(eq(S.companyPractices.requestId, requestId));
    expect(row.actorKey).toBe(ALEX.email);
    expect(row.actorName).toBe(ALEX.name);
  });

  it("imports 5 suppliers / 7 preferences once; RKL single; generator empty", async () => {
    const s = await sup();
    await s.previewSupplierImport();
    await s.applySupplierImport({ data: { requestId: rid() } });
    const again = await s.applySupplierImport({ data: { requestId: rid() } });
    expect(again.status).toBe("already_imported");
    const { db, S, like, eq } = await deps();
    const sups = await db
      .select()
      .from(S.vendorSuppliers)
      .where(like(S.vendorSuppliers.externalId, "lumen-supplier:%"));
    expect(sups.map((x) => x.normalizedName).sort()).toEqual([
      "aura",
      "edward simon company",
      "jci",
      "quality lighting",
      "rkl",
    ]);
    const prefs = await db
      .select()
      .from(S.vendorSupplierPreferences)
      .where(like(S.vendorSupplierPreferences.externalId, "lumen-pref:%"));
    expect(prefs).toHaveLength(7);
    const rkl = sups.find((x) => x.normalizedName === "rkl");
    expect(prefs.filter((p) => p.supplierId === rkl?.id)).toHaveLength(3);
    expect(prefs.some((p) => p.packageType === "generator")).toBe(false);
    for (const x of sups.filter((y) => y.origin === "seed")) {
      expect(x.email).toBeNull();
      expect(x.phone).toBeNull();
      expect(JSON.parse(x.contacts)).toEqual([]);
    }
    const [imp] = await db
      .select()
      .from(S.companySourceImports)
      .where(eq(S.companySourceImports.kind, "suppliers"));
    expect(JSON.parse(imp.result)).toHaveProperty("preferences");
  });

  it("rerun preserves a user-edited contact and a user-edited preference", async () => {
    const { db, S, eq, and } = await deps();
    const [aura] = await db
      .select()
      .from(S.vendorSuppliers)
      .where(eq(S.vendorSuppliers.normalizedName, "aura"));
    const [pref] = await db
      .select()
      .from(S.vendorSupplierPreferences)
      .where(
        and(
          eq(S.vendorSupplierPreferences.supplierId, aura.id),
          eq(S.vendorSupplierPreferences.packageType, "gear"),
        ),
      );
    try {
      await db
        .update(S.vendorSuppliers)
        .set({ phone: "555-0100 (test)" })
        .where(eq(S.vendorSuppliers.id, aura.id));
      await db
        .update(S.vendorSupplierPreferences)
        .set({ rank: 9, userEdited: true })
        .where(eq(S.vendorSupplierPreferences.id, pref.id));
      const { applySuppliers } = await import(
        "@/server/company/supplierImport"
      );
      const r = await applySuppliers(
        { key: ALEX.email, name: ALEX.name },
        { force: true },
      );
      expect(r.created).toBe(0);
      expect(r.conflicts.some((c) => c.includes("Aura"))).toBe(true);
      const [after] = await db
        .select()
        .from(S.vendorSuppliers)
        .where(eq(S.vendorSuppliers.id, aura.id));
      expect(after.phone).toBe("555-0100 (test)");
      const [p2] = await db
        .select()
        .from(S.vendorSupplierPreferences)
        .where(eq(S.vendorSupplierPreferences.id, pref.id));
      expect(p2.rank).toBe(9);
    } finally {
      await db
        .update(S.vendorSuppliers)
        .set({ phone: aura.phone })
        .where(eq(S.vendorSuppliers.id, aura.id));
      await db
        .update(S.vendorSupplierPreferences)
        .set({ rank: pref.rank, userEdited: pref.userEdited })
        .where(eq(S.vendorSupplierPreferences.id, pref.id));
    }
  });

  it("creates company defaults v1 once and applies selected fields to a draft", async () => {
    const df = await def();
    await df.getCompanyDefaults();
    const res = await df.getCompanyDefaults();
    const { db, S, eq } = await deps();
    const seeded = await db
      .select()
      .from(S.companyDefaultVersions)
      .where(
        eq(S.companyDefaultVersions.requestId, "seed-company-defaults-v1"),
      );
    expect(seeded).toHaveLength(1);
    expect(JSON.parse(seeded[0].values)["policy.overhead.rate"]).toBe(0.2848);
    expect(res.versions.at(-1)?.version).toBe(1);

    const diff = await df.companyDefaultsDiff({
      data: { projectId, takeoffId },
    });
    expect(diff.rows.length).toBeGreaterThan(5);
    const requestId = rid();
    const input = {
      projectId,
      takeoffId,
      requestId,
      baseRevision: diff.revision,
      companyVersion: diff.companyVersion,
      paths: ["policy.overhead.rate", "policy.wage.value", "policy.bond.rate"],
    };
    const a = await df.applyCompanyDefaults({ data: input });
    expect(a.status).toBe("saved");
    expect((await df.applyCompanyDefaults({ data: input })).status).toBe(
      "duplicate",
    );
    const [run] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    const est = JSON.parse(run.settings).estimating;
    const latest = res.versions[0].values;
    expect(est.policy.overhead.rate).toBe(latest["policy.overhead.rate"]);
    expect(est.policy.wage.confirmed).toBe(false);
    expect(est.policy.bond.required).toBeNull();
  });
});
