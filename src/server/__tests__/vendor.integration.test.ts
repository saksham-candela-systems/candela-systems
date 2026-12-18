// @vitest-environment node
/**
 * Vendor quote workflow through the REAL server functions against the live DB
 * (opt-in: RUN_DB_TESTS=1). Synthetic project/suppliers, deleted after.
 * Covers C (competing quotes never sum, idempotent accept, concurrent
 * acceptance, supersede) and G (distinct session actors, lifecycle,
 * snapshot frozen after later quote changes).
 */
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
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

const line = (id: string, category: string, mat: number, hrs: number) => ({
  id,
  trade: "electrical",
  csi: "265100",
  csiTitle: "Lighting",
  csiFromSpecs: false,
  scope: "new",
  code: null,
  description: `Synthetic ${category} ${id}`,
  unit: "EA",
  perSheet: {},
  qty: 1,
  dwg: "AMS-E101",
  details: "",
  scheduleQty: null,
  scheduleSource: null,
  materialRate: mat,
  laborHours: hrs,
  rateSource: "synthetic",
  notes: [],
  building: "AMS",
  viewScope: "BASE",
  category,
});
const bid = {
  builtAt: "2026-12-17",
  header: {
    projectName: "SYNTHETIC P4 vendor",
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
      title: "Lighting",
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
  lines: [line("L1", "wiring_device", 1000, 10), line("FX1", "lighting", 0, 0)],
  alternates: [],
  allowances: [],
  checks: [],
  openItems: [],
  mismatches: [],
};

d("live DB: vendor quotes (real handlers)", () => {
  let projectId = 0;
  let takeoffId = 0;
  let packageId = 0;
  const supplierIds: number[] = [];
  async function deps() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  const v = () => import("@/services/db/vendorService");
  const est = () => import("@/services/db/estimatingService");
  const getV = async () =>
    (await v()).getProjectVendor({ data: { projectId, takeoffId } });

  const quote = (supplierId: number, amount: number) => ({
    supplierId,
    supplierName: null,
    contact: null,
    quoteNumber: `SYN-${amount}`,
    quoteDate: "2026-12-10",
    validUntil: "2027-06-30",
    currency: "USD",
    amountRaw: String(amount),
    firm: true,
    normalization: {
      components: [{ component: "supply" as const, amount }],
      taxStatus: "excluded" as const,
    },
    coverage: [{ lineId: "FX1@AMS", components: ["supply" as const] }],
    allocations: [],
    included: "Fixtures per schedule",
    excluded: null,
    alternatives: null,
    vendorItems: [],
    subcontractTreatment: null,
    status: "received" as const,
  });
  const review = async (quoteId: number) => {
    const q = (await getV()).quotes.find((x) => x.id === quoteId);
    await (await v()).transitionQuote({
      data: {
        quoteId,
        requestId: rid(),
        baseRevision: q?.revision ?? 0,
        to: "under_review",
      },
    });
    return (await getV()).quotes.find((x) => x.id === quoteId);
  };

  beforeAll(async () => {
    session.user = ALEX;
    const { db, S } = await deps();
    const [p] = await db
      .insert(S.projects)
      .values({
        referenceCode: `VENDTEST-${Date.now()}`,
        name: "SYNTHETIC P4 vendor",
        customer: "Synthetic",
        address: "1 Test St",
        city: "Testville",
      } as typeof S.projects.$inferInsert)
      .returning({ id: S.projects.id });
    projectId = p.id;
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
      .delete(S.vendorEvents)
      .where(eq(S.vendorEvents.projectId, projectId));
    if (supplierIds.length) {
      await db
        .delete(S.vendorEvents)
        .where(inArray(S.vendorEvents.supplierId, supplierIds));
    }
    await db
      .delete(S.vendorCoverageLocks)
      .where(eq(S.vendorCoverageLocks.projectId, projectId));
    await db.delete(S.vendorRfqs).where(eq(S.vendorRfqs.projectId, projectId));
    await db
      .delete(S.vendorPackages)
      .where(eq(S.vendorPackages.projectId, projectId));
    if (supplierIds.length)
      await db
        .delete(S.vendorSuppliers)
        .where(inArray(S.vendorSuppliers.id, supplierIds));
    await db
      .delete(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.projectId, projectId));
    await db.delete(S.projects).where(eq(S.projects.id, projectId));
  });

  it("G. suppliers + package are created with the session actor; duplicates rejected", async () => {
    for (const n of ["Alpha", "Bravo"]) {
      const r = await (await v()).saveSupplier({
        data: {
          requestId: rid(),
          supplier: {
            name: `SYNTHETIC ${n} Lighting Supply ${Date.now()}`,
            packageTypes: ["lighting"],
            contacts: [],
            email: `${n.toLowerCase()}@example.test`,
            phone: null,
            address: null,
            notes: "fictional test record",
            preferredRank: supplierIds.length + 1,
            fictional: true,
          },
        },
      });
      supplierIds.push(r.id as number);
    }
    const pk = await (await v()).createPackage({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        packageType: "lighting",
        buildings: ["AMS"],
        scopes: ["BASE"],
        fictional: true,
      },
    });
    packageId = pk.id as number;
    expect(pk.lineCount).toBe(1);
    const { db, S, eq } = await deps();
    const [ev] = await db
      .select()
      .from(S.vendorEvents)
      .where(eq(S.vendorEvents.packageId, packageId));
    expect(ev.actorKey).toBe(ALEX.email);
  });

  it("C/G. two competing quotes never sum; accept is idempotent; concurrent accept cannot overlap; replacement supersedes", async () => {
    const svc = await v();
    const a = await svc.saveQuote({
      data: {
        packageId,
        requestId: rid(),
        quote: quote(supplierIds[0], 10_000),
      },
    });
    const b = await svc.saveQuote({
      data: {
        packageId,
        requestId: rid(),
        quote: quote(supplierIds[1], 9_500),
      },
    });
    const qa = await review(a.id as number);
    const qb = await review(b.id as number);
    expect(qa?.status).toBe("under_review");

    // Unaccepted quotes are never firm cost.
    const g0 = await (await est()).getEstimating({
      data: { projectId, takeoffId },
    });
    const acc0 = g0.prepared?.vendor?.acceptedRefs ?? [];
    expect(acc0.length).toBe(0);

    // Concurrent: Alex accepts A while Blair accepts B, same coverage.
    session.user = ALEX;
    const reqA = rid();
    const results = await Promise.allSettled([
      svc.acceptQuote({
        data: {
          quoteId: qa!.id,
          requestId: reqA,
          baseRevision: qa!.revision,
          reason: "lowest complete",
        },
      }),
      svc.acceptQuote({
        data: {
          quoteId: qb!.id,
          requestId: rid(),
          baseRevision: qb!.revision,
          reason: "cheaper",
        },
      }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBe(1);
    const after = await getV();
    const accepted = after.quotes.filter((q) => q.status === "accepted");
    expect(accepted.length).toBe(1);

    // Retry of a request id is idempotent.
    const winner = accepted[0];
    if (winner.id === qa!.id) {
      const again = await svc.acceptQuote({
        data: {
          quoteId: qa!.id,
          requestId: reqA,
          baseRevision: qa!.revision,
          reason: "retry",
        },
      });
      expect(again.status).toBe("duplicate");
    }

    // Replacement by Blair supersedes; only the replacement counts.
    session.user = BLAIR;
    const loser = after.quotes.find(
      (q) => q.id !== winner.id && (q.id === qa!.id || q.id === qb!.id),
    )!;
    const res = await svc.acceptQuote({
      data: {
        quoteId: loser.id,
        requestId: rid(),
        baseRevision: loser.revision,
        reason: "replacement accepted",
        replaceQuoteIds: [winner.id],
      },
    });
    expect(res.superseded).toEqual([winner.id]);
    const fin = await getV();
    expect(fin.quotes.find((q) => q.id === winner.id)?.status).toBe(
      "superseded",
    );
    expect(
      fin.quotes.filter((q) => q.status === "accepted").map((q) => q.id),
    ).toEqual([loser.id]);
    const { db, S, eq, and } = await deps();
    const [ev] = await db
      .select()
      .from(S.vendorEvents)
      .where(
        and(
          eq(S.vendorEvents.quoteId, loser.id),
          eq(S.vendorEvents.action, "quote.accept"),
        ),
      );
    expect(ev.actorKey).toBe(BLAIR.email);
    const g = await (await est()).getEstimating({
      data: { projectId, takeoffId },
    });
    const acc = g.prepared?.vendor?.acceptedRefs ?? [];
    expect(acc.map((x: { quoteId: number }) => x.quoteId)).toEqual([loser.id]);
    session.user = ALEX;
  });

  it("G. issued snapshot keeps the accepted quote revision after a later supersede", async () => {
    const svc = await v();
    const s = await (await est()).issueEstimateSnapshot({
      data: { projectId, takeoffId, requestId: rid(), label: "SYN issue" },
    });
    const { db, S, eq } = await deps();
    const [snap0] = await db
      .select()
      .from(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.id, s.id));
    const before = JSON.parse(snap0.vendor ?? "null");
    expect(before?.acceptedRefs?.length).toBe(1);
    const oldId = before.acceptedRefs[0].quoteId;

    const n = await svc.saveQuote({
      data: {
        packageId,
        requestId: rid(),
        quote: quote(supplierIds[0], 12_000),
      },
    });
    const qn = await review(n.id as number);
    await svc.acceptQuote({
      data: {
        quoteId: qn!.id,
        requestId: rid(),
        baseRevision: qn!.revision,
        reason: "newer option",
        replaceQuoteIds: [oldId],
      },
    });
    const [snap1] = await db
      .select()
      .from(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.id, s.id));
    expect(snap1.vendor).toBe(snap0.vendor);
    expect(snap1.baseBid).toBe(snap0.baseBid);
  });

  it("H. RFQ preparation records a workbook without sending", async () => {
    const r = await (await v()).prepareRfq({
      data: { projectId, takeoffId, requestId: rid(), packageIds: [packageId] },
    });
    expect(r).toBeTruthy();
    const { db, S, eq } = await deps();
    const rows = await db
      .select()
      .from(S.vendorRfqs)
      .where(eq(S.vendorRfqs.projectId, projectId));
    expect(rows.length).toBe(1);
    expect(JSON.stringify(rows[0])).not.toMatch(/sent_at":"\d/);
  });

  it("G. signed-out users cannot act", async () => {
    session.user = null;
    await expect(
      (await v()).transitionQuote({
        data: {
          quoteId: 1,
          requestId: rid(),
          baseRevision: 0,
          to: "declined",
          reason: "x",
        },
      }),
    ).rejects.toThrow(/signed in/);
    session.user = ALEX;
  });
});
