// @vitest-environment node
/**
 * Part 4 vendor workflow through the REAL server functions against the live
 * database (opt-in: RUN_DB_TESTS=1). One isolated synthetic project, deleted
 * afterwards. Actors come from a mocked platform session (two distinct
 * synthetic identities); nothing in a request body chooses the actor.
 */
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));
const session = vi.hoisted(() => ({
  user: { name: "Alice Synthetic", email: "alice@synthetic.test" } as {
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

// Concurrent server-function calls race vitest's mock resolution of the
// dynamically imported viewer; resolve the session actor directly (same
// rule: the session, never the request body).
vi.mock("@/server/cellEdits", async (orig) => ({
  ...(await orig<typeof import("@/server/cellEdits")>()),
  sessionActor: async (action: string) => {
    if (!session.user)
      throw new Error(`You need to be signed in to ${action}.`);
    return {
      kind: "user" as const,
      id: session.user.email,
      name: session.user.name,
      email: session.user.email,
    };
  },
}));

const enabled = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const d = enabled ? describe : describe.skip;
const rid = () => crypto.randomUUID().replace(/-/g, "");
const NAME = `SYNTHETIC P4 integration ${rid().slice(0, 8)} (test fixture)`;

const line = (o: Record<string, unknown>) => ({
  trade: "electrical",
  csi: "260000",
  csiTitle: "Electrical",
  csiFromSpecs: false,
  scope: "new",
  code: null,
  unit: "EA",
  perSheet: {},
  scheduleSource: null,
  scheduleQty: null,
  details: "",
  notes: [],
  rateSource: "synthetic test rate",
  ...o,
});
const fx = (id: string, building: string, qty: number, viewScope = "BASE") =>
  line({
    id,
    building,
    viewScope,
    qty,
    dwg: `${building}-E201`,
    description: "Type A 2x4 LED troffer",
    category: "lighting_fixture",
    system: "lighting_fixture",
    csi: "265100",
    materialRate: 5,
    laborHours: 1,
    definition: {
      key: `${building}|sched|A|0`,
      manufacturer: "Fictional Lighting Co",
      model: "FL-24-40K",
    },
    awaitingQuote: { package: "lighting", budgetPerUnit: 70 },
  });

d("vendor workflow (live DB, synthetic)", () => {
  let projectId = 0;
  let takeoffId = 0;
  const supplierIds: number[] = [];
  const deps = async () => {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  };
  const svc = () => import("@/services/db/vendorService");
  const view = async () =>
    (await svc()).getProjectVendor({ data: { projectId, takeoffId } });

  beforeAll(async () => {
    const { db, S } = await deps();
    const { defaultEstimating } = await import("@/lib/estimating/config");
    const { policyFromPreset } = await import("@/lib/estimating/policy");
    const p = policyFromPreset("candela");
    p.wage = {
      ...p.wage,
      value: 100,
      confirmed: true,
      source: "synthetic wage",
      confirmedBy: "test",
      confirmedAt: new Date().toISOString(),
    };
    p.bond.required = true;
    const bid = {
      builtAt: new Date().toISOString(),
      header: {
        projectName: NAME,
        client: "Synthetic",
        bidDate: null,
        addendaReviewed: null,
        preparedDate: null,
        sources: {},
      },
      prefixesFound: ["E"],
      index: [],
      unreadable: [],
      specSections: [],
      lines: [
        fx("fxA-ams", "AMS", 10),
        fx("fxA-cres", "CRES", 4),
        fx("fxA-ec1", "AMS", 2, "EC-1"),
      ],
      alternates: [
        {
          label: "EC-1",
          kind: "add",
          description: "Synthetic add",
          source: "synthetic",
        },
      ],
      allowances: [],
      checks: [],
      openItems: [],
      mismatches: [],
      blockers: [],
    };
    const [proj] = await db
      .insert(S.projects)
      .values({
        referenceCode: "SYN-P4-IT",
        name: NAME,
        customer: "Synthetic",
        address: "1 Test Way",
        city: "Testville",
        state: "NY",
        notes: "synthetic test fixture",
      } as typeof S.projects.$inferInsert)
      .returning({ id: S.projects.id });
    projectId = proj.id;
    const [run] = await db
      .insert(S.lightingTakeoffs)
      .values({
        projectId,
        status: "ready",
        settings: JSON.stringify({
          estimating: { ...defaultEstimating(), policy: p },
        }),
        result: JSON.stringify({
          builtAt: bid.builtAt,
          header: { projectName: NAME },
          sheets: [],
          fixtureTypes: [],
          groups: [],
          counts: [],
          lines: [],
          flags: [],
          log: [],
          bid,
        }),
      } as typeof S.lightingTakeoffs.$inferInsert)
      .returning({ id: S.lightingTakeoffs.id });
    takeoffId = run.id;
  }, 60000);

  afterAll(async () => {
    if (!projectId) return;
    const { db, S, eq, inArray } = await deps();
    await db
      .delete(S.vendorEvents)
      .where(eq(S.vendorEvents.projectId, projectId));
    await db
      .delete(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.projectId, projectId));
    await db.delete(S.projects).where(eq(S.projects.id, projectId));
    if (supplierIds.length) {
      await db
        .delete(S.vendorEvents)
        .where(inArray(S.vendorEvents.supplierId, supplierIds));
      await db
        .delete(S.vendorSuppliers)
        .where(inArray(S.vendorSuppliers.id, supplierIds));
    }
  }, 60000);

  it("suppliers → package → competing quotes → concurrent accept → allocation → snapshot → supersede", async () => {
    const v = await svc();
    for (const [i, nm] of [
      "Fictional Lumen Supply A (test)",
      "Fictional Lumen Supply B (test)",
    ].entries()) {
      const r = await v.saveSupplier({
        data: {
          requestId: rid(),
          supplier: {
            name: `${nm} ${rid().slice(0, 6)}`,
            packageTypes: ["lighting"],
            contacts: [],
            email: "rfq@example.test",
            phone: null,
            address: null,
            notes: null,
            preferredRank: i + 1,
            fictional: true,
          },
        } as never,
      });
      supplierIds.push((r as { id: number }).id);
    }
    const pk = await v.createPackage({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        packageType: "lighting",
        buildings: [],
        scopes: [],
        fictional: true,
      },
    });
    expect(pk.lineCount).toBe(3);
    const pkId = Number(pk.id);
    const { db, S, eq } = await deps();
    const [pkg] = await db
      .select()
      .from(S.vendorPackages)
      .where(eq(S.vendorPackages.id, pkId));
    const lineIds = JSON.parse(pkg.lineIds) as string[];

    const quote = (
      supplierId: number,
      amount: number,
      allocations: { building: string; scope: string; amount: number }[],
    ) => ({
      supplierId,
      supplierName: null,
      contact: null,
      quoteNumber: `Q-${amount}`,
      quoteDate: "2026-12-01",
      validUntil: "2027-06-30",
      currency: "USD",
      amountRaw: String(amount),
      firm: true,
      normalization: {
        components: [{ component: "supply" as const, amount }],
        taxStatus: "excluded" as const,
      },
      coverage: lineIds.map((lineId) => ({
        lineId,
        components: ["supply" as const],
      })),
      allocations,
      included: "Fixtures per schedule",
      excluded: null,
      alternatives: null,
      vendorItems: [],
      subcontractTreatment: null,
      status: "received" as const,
    });
    const alloc = [
      { building: "AMS", scope: "BASE", amount: 6000 },
      { building: "CRES", scope: "BASE", amount: 2000 },
      { building: "AMS", scope: "EC-1", amount: 2000 },
    ];
    const qa = await v.saveQuote({
      data: {
        packageId: pkId,
        requestId: rid(),
        quote: quote(supplierIds[0], 10000, alloc),
      },
    });
    const qb = await v.saveQuote({
      data: {
        packageId: pkId,
        requestId: rid(),
        quote: quote(supplierIds[1], 11000, [
          { building: "AMS", scope: "BASE", amount: 6600 },
          { building: "CRES", scope: "BASE", amount: 2200 },
          { building: "AMS", scope: "EC-1", amount: 2200 },
        ]),
      },
    });
    const qaId = Number(qa.id);
    const qbId = Number(qb.id);
    const rev = async (id: number) =>
      (
        await db.select().from(S.vendorQuotes).where(eq(S.vendorQuotes.id, id))
      )[0];
    for (const id of [qaId, qbId]) {
      const r = await rev(id);
      await v.transitionQuote({
        data: {
          quoteId: id,
          requestId: rid(),
          baseRevision: r.revision,
          to: "under_review",
        },
      });
    }
    // Received/under review ≠ accepted; competing quotes are not summed.
    let vw = await view();
    expect(vw.report?.acceptedRefs ?? []).toHaveLength(0);

    // Two concurrent acceptances of competing quotes over the same scope.
    const [ra, rb] = [await rev(qaId as number), await rev(qbId as number)];
    const accReq = rid();
    const results = await Promise.allSettled([
      v.acceptQuote({
        data: {
          quoteId: ra.id,
          requestId: accReq,
          baseRevision: ra.revision,
          reason: "lowest compliant",
        },
      }),
      v.acceptQuote({
        data: {
          quoteId: rb.id,
          requestId: rid(),
          baseRevision: rb.revision,
          reason: "race",
        },
      }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const accepted = (
      await db
        .select()
        .from(S.vendorQuotes)
        .where(eq(S.vendorQuotes.packageId, pkId))
    ).filter((q) => q.status === "accepted");
    expect(accepted).toHaveLength(1);
    const winner = accepted[0];
    const loser = winner.id === qaId ? rb : ra;

    // Retry of the same request is idempotent.
    if (winner.id === qaId) {
      const again = await v.acceptQuote({
        data: {
          quoteId: ra.id,
          requestId: accReq,
          baseRevision: ra.revision,
          reason: "retry",
        },
      });
      expect(again.status).toBe("duplicate");
    }
    // Actor is the session user.
    const [ev] = await db
      .select()
      .from(S.vendorEvents)
      .where(eq(S.vendorEvents.quoteId, winner.id));
    expect(JSON.stringify(ev)).toContain("alice@synthetic.test");

    vw = await view();
    expect(vw.report?.acceptedRefs.map((r) => r.quoteId)).toEqual([winner.id]);
    const rows = (vw.report?.rows ?? []).filter((r) => r.quoteId === winner.id);
    const by = (b: string, sc: string) =>
      rows
        .filter((r) => r.building === b && r.scope === sc)
        .reduce((t, r) => t + r.amount, 0);
    const total = winner.id === qaId ? [6000, 2000, 2000] : [6600, 2200, 2200];
    expect([by("AMS", "BASE"), by("CRES", "BASE"), by("AMS", "EC-1")]).toEqual(
      total,
    );
    expect(rows.reduce((t, r) => t + r.amount, 0)).toBe(winner.amount);
    expect(vw.report?.unallocated ?? []).toEqual([]);

    // Issue a snapshot, then a different user replaces the accepted quote.
    const est = await import("@/services/db/estimatingService");
    const snap = await est.issueEstimateSnapshot({
      data: {
        projectId,
        takeoffId,
        requestId: rid(),
        label: "P4 synthetic issue",
      },
    });
    const [s0] = await db
      .select()
      .from(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.id, snap.id));
    expect(s0.vendor).toContain(`"quoteId":${winner.id}`);

    session.user = { name: "Bob Synthetic", email: "bob@synthetic.test" };
    const lr = await rev(loser.id);
    await v.acceptQuote({
      data: {
        quoteId: lr.id,
        requestId: rid(),
        baseRevision: lr.revision,
        reason: "replacement",
        replaceQuoteIds: [winner.id],
      },
    });
    const after = await db
      .select()
      .from(S.vendorQuotes)
      .where(eq(S.vendorQuotes.packageId, pkId));
    expect(after.find((q) => q.id === winner.id)?.status).toBe("superseded");
    expect(
      after.filter((q) => q.status === "accepted").map((q) => q.id),
    ).toEqual([lr.id]);
    expect(after.find((q) => q.id === lr.id)?.reviewerKey).toBe(
      "bob@synthetic.test",
    );
    vw = await view();
    expect(vw.report?.acceptedRefs.map((r) => r.quoteId)).toEqual([lr.id]);

    // Issued snapshot is unchanged by later quote decisions.
    const [s1] = await db
      .select()
      .from(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.id, snap.id));
    expect(s1.vendor).toBe(s0.vendor);
    expect(s1.baseBid).toBe(s0.baseBid);

    // RFQ preparation records a workbook but sends nothing.
    const rfq = await v.prepareRfq({
      data: { projectId, takeoffId, requestId: rid(), packageIds: [pkId] },
    });
    expect(rfq.sent).toBe(false);
    expect(rfq.rows).toBeGreaterThanOrEqual(3);
    const XLSX = await import("xlsx");
    const wb = XLSX.read(Buffer.from(rfq.base64, "base64"), {
      type: "buffer",
      cellFormula: true,
      cellStyles: true,
    });
    let text = "";
    for (const n of wb.SheetNames) {
      const ws = wb.Sheets[n];
      for (const [k, c] of Object.entries(ws)) {
        if (k.startsWith("!")) continue;
        const cell = c as { v?: unknown; f?: string; c?: unknown };
        if (cell.f) throw new Error(`formula in vendor RFQ: ${n}!${k}`);
        if (cell.c) throw new Error(`comment in vendor RFQ: ${n}!${k}`);
        text += ` ${String(cell.v ?? "")}`;
      }
    }
    expect(text).toContain("FL-24-40K");
    expect(text).not.toMatch(
      /wage|markup|margin|contingency|budget|overhead|profit|\$100|10,?000|6,?000/i,
    );
    const events = await db
      .select()
      .from(S.vendorEvents)
      .where(eq(S.vendorEvents.projectId, projectId));
    expect(events.filter((e) => e.action === "rfq.prepare")).toHaveLength(1);
    expect(events.some((e) => /send|deliver/.test(e.action))).toBe(false);
    session.user = { name: "Alice Synthetic", email: "alice@synthetic.test" };
  }, 180000);

  it("defect fixes A/B/G/H/I through the real service functions", async () => {
    const v = await svc();
    session.user = { name: "Alice Synthetic", email: "alice@synthetic.test" };
    const { db, S, eq, and } = await deps();
    const [pkg] = await db
      .select()
      .from(S.vendorPackages)
      .where(
        and(
          eq(S.vendorPackages.projectId, projectId),
          eq(S.vendorPackages.packageType, "lighting"),
        ),
      );
    const pkId = pkg.id;

    // H: createPackage retry with the same request id returns the same id.
    const req = rid();
    const g1 = await v.createPackage({
      data: {
        projectId,
        takeoffId,
        requestId: req,
        packageType: "gear",
        buildings: [],
        scopes: [],
        fictional: true,
      },
    });
    const g2 = await v.createPackage({
      data: {
        projectId,
        takeoffId,
        requestId: req,
        packageType: "gear",
        buildings: [],
        scopes: [],
        fictional: true,
      },
    });
    expect(g2.status).toBe("duplicate");
    expect(g2.id).toBe(g1.id);

    // G + A: empty required package is a typed, non-acknowledgeable issue;
    // the generic resolve is refused by the server.
    let vw = await view();
    const empty = vw.report?.issues.find(
      (i) => i.packageId === g1.id && i.category === "empty_package",
    );
    expect(empty?.acknowledgeable).toBe(false);
    await expect(
      v.recordPackageDecision({
        data: {
          packageId: Number(g1.id),
          requestId: rid(),
          kind: "resolve_issue",
          issueId: empty?.id ?? "",
          reason: "fine",
        },
      }),
    ).rejects.toThrow(/cannot be acknowledged/);

    // H: concurrent package edits on the same base revision — one wins.
    const [gp] = await db
      .select()
      .from(S.vendorPackages)
      .where(eq(S.vendorPackages.id, Number(g1.id)));
    const edits = await Promise.allSettled(
      ["A", "B"].map((x) =>
        v.updatePackage({
          data: {
            packageId: gp.id,
            requestId: rid(),
            baseRevision: gp.revision,
            patch: { requirements: `edit ${x}` },
          },
        }),
      ),
    );
    expect(edits.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [gp2] = await db
      .select()
      .from(S.vendorPackages)
      .where(eq(S.vendorPackages.id, gp.id));
    expect(gp2.revision).toBe(gp.revision + 1);

    // H: concurrent revisions of the same quote never share a version.
    const [acc] = await db
      .select()
      .from(S.vendorQuotes)
      .where(
        and(
          eq(S.vendorQuotes.packageId, pkId),
          eq(S.vendorQuotes.status, "accepted"),
        ),
      );
    const base = {
      supplierId: null,
      supplierName: "Fictional Rev Supplier (test)",
      contact: null,
      quoteNumber: "R",
      quoteDate: null,
      validUntil: null,
      currency: "USD",
      amountRaw: "100",
      firm: true,
      normalization: {
        components: [{ component: "supply" as const, amount: 100 }],
        taxStatus: "excluded" as const,
      },
      coverage: [],
      allocations: [],
      included: null,
      excluded: null,
      alternatives: null,
      vendorItems: [],
      subcontractTreatment: null,
      status: "received" as const,
    };
    const revs = await Promise.all(
      [1, 2].map(() =>
        v.saveQuote({
          data: {
            packageId: pkId,
            requestId: rid(),
            reviseQuoteId: acc.id,
            quote: base,
          },
        }),
      ),
    );
    const nos = revs.map((r) => r.revisionNo);
    expect(new Set(nos).size).toBe(2);

    // B: accepted quote froze its scope; a qty change makes it stale until
    // re-confirmed with a reason.
    expect(JSON.parse(acc.scopeFingerprints ?? "[]")).toHaveLength(3);
    const [run] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    const original = run.result as string;
    const changed = JSON.parse(original);
    changed.bid.lines[0].qty = 20;
    await db
      .update(S.lightingTakeoffs)
      .set({ result: JSON.stringify(changed) })
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    try {
      vw = await view();
      const st = vw.report?.issues.find(
        (i) => i.category === "stale_coverage" && i.quoteId === acc.id,
      );
      expect(st?.message).toMatch(/qty 10 → 20/);
      expect(
        vw.report?.acceptedRefs.find((r) => r.quoteId === acc.id)?.provisional,
      ).toBe(true);
      const dash = (await v.vendorDashboard()).find((r) => r.id === pkId);
      expect(dash?.ready).toBe(false);
      const [a2] = await db
        .select()
        .from(S.vendorQuotes)
        .where(eq(S.vendorQuotes.id, acc.id));
      await v.reconfirmQuoteScope({
        data: {
          quoteId: acc.id,
          requestId: rid(),
          baseRevision: a2.revision,
          reason: "vendor confirmed unit price holds for 20",
        },
      });
      vw = await view();
      expect(
        vw.report?.issues.some(
          (i) => i.category === "stale_coverage" && i.quoteId === acc.id,
        ),
      ).toBe(false);
    } finally {
      await db
        .update(S.lightingTakeoffs)
        .set({ result: original })
        .where(eq(S.lightingTakeoffs.id, takeoffId));
    }

    // I: RFQ idempotent (identical bytes/version) and never contains
    // internal supplier notes.
    const sup = await v.saveSupplier({
      data: {
        requestId: rid(),
        supplier: {
          name: `Fictional Notes Supplier ${rid().slice(0, 6)} with a very long similar name`,
          packageTypes: ["lighting"],
          contacts: [],
          email: null,
          phone: null,
          address: null,
          notes:
            "INTERNAL: historical Shaker HS price $4,321 — do not disclose",
          preferredRank: null,
          fictional: true,
        },
      } as never,
    });
    supplierIds.push(Number(sup.id));
    const [pk2] = await db
      .select()
      .from(S.vendorPackages)
      .where(eq(S.vendorPackages.id, pkId));
    await v.setPackageSuppliers({
      data: {
        packageId: pkId,
        requestId: rid(),
        baseRevision: pk2.revision,
        entries: [
          { supplierId: Number(sup.id), customName: null, role: "preferred" },
        ],
      },
    });
    const rreq = rid();
    const r1 = await v.prepareRfq({
      data: { projectId, takeoffId, requestId: rreq, packageIds: [pkId] },
    });
    const r2 = await v.prepareRfq({
      data: { projectId, takeoffId, requestId: rreq, packageIds: [pkId] },
    });
    expect(r2.base64).toBe(r1.base64);
    expect(r2.version).toBe(r1.version);
    expect(r2.fileSha256).toBe(r1.fileSha256);
    const XLSX = await import("xlsx");
    const wb = XLSX.read(Buffer.from(r1.base64, "base64"), { type: "buffer" });
    const all = wb.SheetNames.map((n) =>
      XLSX.utils.sheet_to_csv(wb.Sheets[n]),
    ).join("\n");
    expect(all).not.toMatch(/Shaker|INTERNAL|4,?321/);
    const par = await Promise.all(
      [1, 2].map(() =>
        v.prepareRfq({
          data: { projectId, takeoffId, requestId: rid(), packageIds: [pkId] },
        }),
      ),
    );
    expect(new Set(par.map((x) => x.version)).size).toBe(2);
  }, 240000);
});
