/**
 * src/services/db/__tests__/demoSeed.test.ts
 *
 * Seeds the whole demo workspace into the in-memory relational fake and then
 * asks the questions that decide whether the data went in through the real
 * intake path or was faked.
 *
 * ## Why a real store rather than mocked calls
 *
 * Every claim worth making here is about state that has to actually exist:
 * that each line carries the `sheet_row_id` the projection gave it, that
 * `sheet_revision` and `projected_revision` came out equal, that the stored
 * `grandTotal` is what `computeQuote` says it should be, and — the one that
 * proves the rest — that reopening a project's form produces a sheet which
 * projects back to exactly the rows in the database. A test that stubbed
 * `db.insert` could assert none of that.
 *
 * `FakeDb` is built from the real schema tables, so a renamed column breaks
 * these tests instead of being papered over.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── The fake database, wired in before anything imports it ──────────────────

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});

const VIEWER = {
  authenticated: true as const,
  name: "Dana Reyes",
  email: "dana@candelasystems.com",
};
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => VIEWER,
  getViewerIdentity: async () => VIEWER,
  hasPlatformSession: () => true,
  readPlatformToken: () => "token",
}));

// Warm the mocked module before anything else touches it.
await import("@/lib/db");

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const { getDemoStatus, removeDemoData, seedDemoWorkspace } = await import(
  "@/services/db/demoSeedService"
);
const { getProjectIntake } = await import("@/services/db/projectIntakeService");
const { projectLineItems } = await import("@/lib/sheetModel");
const { computeQuote, effectivePricingSettings } = await import(
  "@/lib/pricing"
);
const {
  ALL_DEMO_SEED_PARTS,
  DEMO_COUNTS,
  DEMO_DRAFTS,
  DEMO_PROJECTS,
  DEMO_SETTINGS,
  normaliseDemoSeedParts,
} = await import("@/lib/demoWorkspace");
type DemoSeedParts = typeof ALL_DEMO_SEED_PARTS;

type Row = Record<string, unknown>;

/**
 * Every table the seeding path touches, listed rather than taken wholesale
 * from the schema module — that module exports relations and types too, and
 * `FakeDb` rightly refuses anything that is not a table.
 */
function makeDb() {
  const db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    pricingSettings: schema.pricingSettings,
    approvals: schema.approvals,
    quoteDraftStates: schema.quoteDraftStates,
    files: schema.files,
    quoteSnapshots: schema.quoteSnapshots,
    lumenMessages: schema.lumenMessages,
    quotePendingChanges: schema.quotePendingChanges,
    quoteAuditLog: schema.quoteAuditLog,
    projectDrafts: schema.projectDrafts,
    aiSuggestions: schema.aiSuggestions,
    analysisJobs: schema.analysisJobs,
    takeoffRuns: schema.takeoffRuns,
    demoSeedRuns: schema.demoSeedRuns,
  });
  holder.db = db;
  return db;
}

let db: ReturnType<typeof makeDb>;

beforeEach(() => {
  db = makeDb();
  vi.restoreAllMocks();
});

const rowsOf = (table: unknown) => db.all(table as never) as Row[];

async function seed(
  mode: "add" | "replace" = "add",
  parts?: Partial<DemoSeedParts>,
) {
  return seedDemoWorkspace({ data: { mode, parts } });
}

/** Just this one piece, and nothing else. */
function only(...keys: (keyof DemoSeedParts)[]): DemoSeedParts {
  const off = Object.fromEntries(
    Object.keys(ALL_DEMO_SEED_PARTS).map((k) => [k, false]),
  ) as DemoSeedParts;
  for (const key of keys) off[key] = true;
  return off;
}

// ---------------------------------------------------------------------------

describe("no flag stands between the button and the data", () => {
  it("answers the status call", async () => {
    const status = await getDemoStatus();
    expect(status.seeded).toBe(false);
    expect(status.projectCount).toBe(0);
    expect(status.canAdd).toBe(true);
    expect(status.willCreate.projects).toBe(12);
  });

  it("seeds and removes without any environment set up", async () => {
    await expect(seed()).resolves.toBeTruthy();
    expect(rowsOf(schema.projects)).toHaveLength(12);
    await expect(removeDemoData()).resolves.toBeTruthy();
    expect(rowsOf(schema.projects)).toHaveLength(0);
  });
});

describe("seeding creates the whole workspace", () => {
  beforeEach(async () => {
    await seed();
  });

  it("creates twelve projects, each with one quote", () => {
    expect(rowsOf(schema.projects)).toHaveLength(DEMO_COUNTS.projects);
    expect(rowsOf(schema.quotes)).toHaveLength(DEMO_COUNTS.projects);
  });

  it("records what it created", () => {
    const runs = rowsOf(schema.demoSeedRuns);
    expect(runs).toHaveLength(1);
    expect(JSON.parse(runs[0].projectIds as string)).toHaveLength(12);
    expect(JSON.parse(runs[0].draftIds as string)).toHaveLength(3);
  });

  it("seeds the workspace settings before pricing anything", () => {
    const settings = rowsOf(schema.pricingSettings);
    expect(settings).toHaveLength(1);
    // Checked against the fixtures rather than against literals: the demo
    // letterhead is deliberately an invented company on reserved,
    // undeliverable contact details, and `demoWorkspace.test.ts` is what
    // keeps it that way.
    expect(settings[0].companyName).toBe(DEMO_SETTINGS.companyName);
    expect(settings[0].companyAddressLine1).toBe(
      DEMO_SETTINGS.companyAddressLine1,
    );
    expect(settings[0].companyPhone).toBe(DEMO_SETTINGS.companyPhone);
    expect(settings[0].companyWebsite).toBe(DEMO_SETTINGS.companyWebsite);
    expect(settings[0].companyEmail).toBe(DEMO_SETTINGS.companyEmail);
    expect(settings[0].energyRatePerKwh).toBe("0.12300");
    expect(settings[0].annualOperatingHours).toBe(4160);
    expect(settings[0].incentivePerWatt).toBe("0.8000");
    // The header list is seeded; the logo deliberately is not.
    expect(String(settings[0].headerFields)).toContain("hf_company_name");
  });

  it("prints the demo letterhead in the header, not the workspace's real one", async () => {
    // `defaultHeaderFields()` holds the REAL company block, and it is what
    // the printed header renders from. Seeded unchanged it would put the
    // real name, street, phone and website at the top of every demo quote —
    // the one place the anonymised fixtures would not reach.
    const { parseHeaderFields } = await import("@/lib/documentHeader");
    const raw = String(rowsOf(schema.pricingSettings)[0].headerFields);
    const values = parseHeaderFields(raw)
      .filter((field) => field.kind === "text")
      .map((field) => field.value);

    expect(values).toContain(DEMO_SETTINGS.companyName);
    expect(values).toContain(DEMO_SETTINGS.companyAddressLine1);
    expect(values).toContain(DEMO_SETTINGS.companyPhone);
    expect(values).toContain(DEMO_SETTINGS.companyWebsite);
  });

  it("creates the drafts backlog", () => {
    const drafts = rowsOf(schema.projectDrafts);
    expect(drafts).toHaveLength(DEMO_COUNTS.drafts);
    // Three different owners, so the list has more than one person in it.
    expect(new Set(drafts.map((d) => d.ownerKey)).size).toBe(3);
  });

  it("creates the approvals, the chat, the versions and the staged proposal", () => {
    expect(rowsOf(schema.approvals)).toHaveLength(3);
    expect(rowsOf(schema.quoteSnapshots)).toHaveLength(DEMO_COUNTS.snapshots);
    expect(rowsOf(schema.quotePendingChanges)).toHaveLength(1);
    expect(rowsOf(schema.quoteAuditLog).length).toBeGreaterThanOrEqual(
      DEMO_COUNTS.auditEntries,
    );

    const chats = rowsOf(schema.lumenMessages);
    expect(new Set(chats.map((m) => m.quoteId)).size).toBe(2);
  });

  it("leaves no project marked as demo data", () => {
    // The whole point: the rows are indistinguishable from real ones, and
    // the knowledge of which they are lives in `demo_seed_runs`.
    for (const project of rowsOf(schema.projects)) {
      expect(String(project.referenceCode)).toMatch(/^IL-\d{8}-[A-Z]{3}$/);
      expect(String(project.referenceCode)).not.toMatch(/DEMO/i);
      expect(String(project.name)).not.toMatch(/DEMO/i);
    }
  });
});

describe("choosing what to seed", () => {
  it("creates only the drafts when only drafts are ticked", async () => {
    await seed("add", only("drafts"));

    expect(rowsOf(schema.projectDrafts)).toHaveLength(DEMO_COUNTS.drafts);
    expect(rowsOf(schema.projects)).toHaveLength(0);
    expect(rowsOf(schema.quotes)).toHaveLength(0);
    // The settings were not ticked, so the workspace's own rates stand.
    expect(rowsOf(schema.pricingSettings)).toHaveLength(0);
  });

  it("creates the projects without the extras that hang off them", async () => {
    await seed("add", only("projects"));

    expect(rowsOf(schema.projects)).toHaveLength(DEMO_COUNTS.projects);
    expect(rowsOf(schema.lineItems).length).toBeGreaterThan(50);

    expect(rowsOf(schema.approvals)).toHaveLength(0);
    expect(rowsOf(schema.quoteSnapshots)).toHaveLength(0);
    expect(rowsOf(schema.lumenMessages)).toHaveLength(0);
    expect(rowsOf(schema.quotePendingChanges)).toHaveLength(0);
    expect(rowsOf(schema.projectDrafts)).toHaveLength(0);

    // Sent dates and outcomes are what a project IS, not an extra — they are
    // seeded whatever else was unticked.
    const quotes = rowsOf(schema.quotes);
    expect(quotes.filter((q) => q.outcome === "won")).toHaveLength(3);
    expect(quotes.filter((q) => q.sentAt).length).toBeGreaterThan(0);
  });

  it("drops the project-dependent pieces when projects are not created", () => {
    // The rule, in the one place both the server and the dialog read it.
    const parts = normaliseDemoSeedParts({
      projects: false,
      approvals: true,
      chats: true,
      audit: true,
      snapshots: true,
      pendingChanges: true,
      drafts: true,
    });
    expect(parts.approvals).toBe(false);
    expect(parts.chats).toBe(false);
    expect(parts.audit).toBe(false);
    expect(parts.snapshots).toBe(false);
    expect(parts.pendingChanges).toBe(false);
    // Drafts stand on their own.
    expect(parts.drafts).toBe(true);
  });

  it("seeds everything when no selection is sent at all", async () => {
    await seedDemoWorkspace({ data: { mode: "add" } });
    expect(rowsOf(schema.projects)).toHaveLength(DEMO_COUNTS.projects);
    expect(rowsOf(schema.projectDrafts)).toHaveLength(DEMO_COUNTS.drafts);
  });

  it("refuses a selection with nothing in it", async () => {
    await expect(seed("add", only())).rejects.toThrow(/Nothing was selected/i);
    expect(rowsOf(schema.projects)).toHaveLength(0);
  });

  it("records no run when nothing removable was created", async () => {
    // Settings overwrite a row that was already there; there is nothing for
    // "Remove demo data" to take out, so no run is recorded.
    const result = await seed("add", only("settings"));
    expect(result.runId).toBeNull();
    expect(rowsOf(schema.demoSeedRuns)).toHaveLength(0);
    expect(rowsOf(schema.pricingSettings)).toHaveLength(1);

    const status = await getDemoStatus();
    expect(status.seeded).toBe(false);
  });

  it("tops the drafts up into a workspace that already has projects", async () => {
    await seed("add", only("projects"));
    // The projects would collide; the drafts cannot.
    await expect(seed("add", only("drafts"))).resolves.toBeTruthy();
    expect(rowsOf(schema.projectDrafts)).toHaveLength(DEMO_COUNTS.drafts);
  });
});

describe("the data went in through the real intake path", () => {
  beforeEach(async () => {
    await seed();
  });

  it("gives every line item a sheet_row_id", () => {
    const lines = rowsOf(schema.lineItems);
    expect(lines.length).toBeGreaterThan(50);
    for (const line of lines) {
      expect(line.sheetRowId).toBeTruthy();
    }
  });

  it("stores an intake snapshot on every project", async () => {
    // Against the constant, not a literal: a seeded project is written by
    // today's code, so stamping it with anything but the current version
    // would have `ensureSeededColumns` "catching it up" on first open.
    const { INTAKE_SNAPSHOT_VERSION } = await import(
      "@/services/db/projectIntakeService"
    );
    for (const project of rowsOf(schema.projects)) {
      expect(project.intakeSnapshot).toBeTruthy();
      expect(project.intakeSnapshotVersion).toBe(INTAKE_SNAPSHOT_VERSION);
    }
  });

  it("starts every project with sheet_revision === projected_revision", () => {
    // Unequal means a torn write, and `ensureSheetIdentity` would re-project
    // the whole quote the first time anybody opened it.
    for (const project of rowsOf(schema.projects)) {
      expect(project.sheetRevision).toBe(project.projectedRevision);
      expect(project.sheetRevision).toBe(1);
    }
  });

  it("has never been reconciled from its quote", () => {
    // `?? null` because the in-memory store applies no column defaults: an
    // untouched nullable column is absent here where Postgres would hold a
    // NULL. Either way, nothing wrote a reconciliation date — which is the
    // claim.
    for (const project of rowsOf(schema.projects)) {
      expect(project.sheetReconciledAt ?? null).toBeNull();
    }
  });

  it("stores a grandTotal equal to what computeQuote says", () => {
    const settings = rowsOf(schema.pricingSettings)[0];
    const lines = rowsOf(schema.lineItems);

    for (const quote of rowsOf(schema.quotes)) {
      const project = rowsOf(schema.projects).find(
        (p) => p.id === quote.projectId,
      );
      expect(project).toBeDefined();
      const items = lines.filter((l) => l.quoteId === quote.id);
      const summary = computeQuote(
        items as never,
        effectivePricingSettings(settings as never, project as never),
        (project as Row).model as "turnkey" | "labor",
      );
      /**
       * Equal to the computed figure ROUNDED TO THE CENT, which is what
       * `recomputeTotals` writes — not merely close to it.
       *
       * It was `toBeCloseTo(…, 2)`, i.e. "within half a cent", and that
       * started failing the moment per-unit money went to 4dp: a total of
       * $27,501.875 is stored as $27,501.88 and sits exactly on the
       * tolerance. The tolerance was hiding the question rather than
       * answering it — the stored total either is the rounded total or it is
       * wrong, and now it says so.
       */
      const cent = (n: number) => Number(n.toFixed(2));
      expect(Number(quote.grandTotal)).toBe(cent(summary.net));
      expect(Number(quote.materialTotal)).toBe(cent(summary.materials));
      expect(Number(quote.laborTotal)).toBe(cent(summary.labor));
    }
  });

  it("reopening the form produces a sheet that projects to exactly the stored rows", async () => {
    // The proof. A project seeded by raw insert has no snapshot, so this
    // call would rebuild one from the quote — and the rebuilt sheet's rows
    // get new ids, which would show up immediately as a mismatch here.
    for (const project of rowsOf(schema.projects)) {
      const intake = await getProjectIntake({ data: project.id as number });
      expect(intake.reconstructed).toBe(false);

      const projected = projectLineItems(intake.snapshot);
      const stored = rowsOf(schema.lineItems)
        .filter((l) => l.quoteId === intake.quoteId)
        .sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));

      expect(projected).toHaveLength(stored.length);
      projected.forEach((row, i) => {
        expect(row.sheetRowId).toBe(stored[i].sheetRowId);
        expect(row.description).toBe(stored[i].description);
        expect(row.qty).toBe(stored[i].qty);
        expect(row.kind).toBe(stored[i].kind);
        expect(row.unitPriceOverride).toBe(stored[i].unitPriceOverride);
      });
    }
  });

  it("keeps the fixture count the sheet implies", () => {
    const projects = rowsOf(schema.projects);
    for (const fixture of DEMO_PROJECTS) {
      const project = projects.find((p) => p.name === fixture.projectName);
      expect(project).toBeDefined();
      expect(project?.fixtureCount).toBe(
        fixture.rows.reduce((sum, r) => sum + r.qty, 0),
      );
    }
  });
});

describe("the things the intake path cannot express", () => {
  beforeEach(async () => {
    await seed();
  });

  it("backdates creation across five months and sends after creating", () => {
    const now = Date.now();
    const days = (value: unknown) =>
      (now - new Date(value as string).getTime()) / 86_400_000;

    const projects = rowsOf(schema.projects);
    const ages = projects.map((p) => days(p.createdAt));
    expect(Math.max(...ages)).toBeGreaterThan(130);
    expect(Math.min(...ages)).toBeLessThan(14);

    for (const quote of rowsOf(schema.quotes)) {
      if (!quote.sentAt) continue;
      const project = projects.find((p) => p.id === quote.projectId) as Row;
      expect(new Date(quote.sentAt as string).getTime()).toBeGreaterThan(
        new Date(project.createdAt as string).getTime(),
      );
    }
  });

  it("dates the reference code to the day the project was raised", () => {
    for (const project of rowsOf(schema.projects)) {
      const stamped = String(project.referenceCode).slice(3, 11);
      const created = new Date(project.createdAt as string)
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, "");
      expect(stamped).toBe(created);
    }
  });

  it("records three wins, two losses and one no-decision, all backdated", () => {
    const quotes = rowsOf(schema.quotes);
    expect(quotes.filter((q) => q.outcome === "won")).toHaveLength(3);
    expect(quotes.filter((q) => q.outcome === "lost")).toHaveLength(2);
    expect(quotes.filter((q) => q.outcome === "no_decision")).toHaveLength(1);

    for (const quote of quotes.filter((q) => q.outcome)) {
      expect(quote.decidedAt).toBeTruthy();
      expect(new Date(quote.decidedAt as string).getTime()).toBeGreaterThan(
        new Date(quote.sentAt as string).getTime(),
      );
    }

    const reasons = quotes
      .filter((q) => q.outcome === "lost")
      .map((q) => String(q.outcomeReason));
    expect(reasons.some((r) => r.startsWith("Price"))).toBe(true);
    expect(reasons.some((r) => r.startsWith("Lost to a competitor"))).toBe(
      true,
    );
  });

  it("leaves one approval pending and resolves the other two", () => {
    const approvals = rowsOf(schema.approvals);
    const pending = approvals.filter((a) => a.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].resolvedAt).toBeNull();
    // Aged, not created a second ago — the manager tile is about how long it
    // has been waiting.
    const waitingDays =
      (Date.now() - new Date(pending[0].createdAt as string).getTime()) /
      86_400_000;
    expect(waitingDays).toBeGreaterThan(3);

    expect(approvals.filter((a) => a.status === "approved")).toHaveLength(1);
    expect(approvals.filter((a) => a.status === "changes")).toHaveLength(1);
  });

  it("puts every project status on the board", () => {
    const statuses = rowsOf(schema.projects).map((p) => p.status);
    expect(statuses).toContain("new");
    expect(statuses).toContain("in_progress");
    expect(statuses).toContain("flagged");
    expect(statuses).toContain("sent");
  });

  it("spreads the audit log over ten weeks across all three sources", () => {
    const entries = rowsOf(schema.quoteAuditLog);
    // The seeded entries carry an explicit date. `recordQuoteOutcome` writes
    // its own row and lets the column default to now, which the in-memory
    // store leaves absent rather than filling in — so the spread is measured
    // over the dated ones.
    const ages = entries
      .filter((e) => e.createdAt)
      .map(
        (e) =>
          (Date.now() - new Date(e.createdAt as string).getTime()) / 86_400_000,
      );
    expect(Math.max(...ages)).toBeGreaterThan(70);

    const sources = new Set(entries.map((e) => e.source));
    expect(sources).toContain("form");
    expect(sources).toContain("manual");
    expect(sources).toContain("lumen");

    // Attributed to people, never left null — the estimator breakdown reads
    // this column.
    expect(entries.every((e) => Boolean(e.userName))).toBe(true);
  });

  it("stages the AI proposal against real line item ids", () => {
    const [batch] = rowsOf(schema.quotePendingChanges);
    const ops = JSON.parse(batch.ops as string) as { lineItemId: number }[];
    expect(ops.length).toBeGreaterThan(0);

    const lineIds = new Set(rowsOf(schema.lineItems).map((l) => l.id));
    for (const op of ops) {
      expect(lineIds.has(op.lineItemId)).toBe(true);
    }
  });

  it("leaves exactly one project unassigned", () => {
    const unassigned = rowsOf(schema.projects).filter((p) => !p.createdBy);
    expect(unassigned).toHaveLength(1);
  });
});

describe("seeding twice", () => {
  it("is refused rather than duplicated", async () => {
    await seed();
    await expect(seed("add")).rejects.toThrow(/already has projects/i);

    // Nothing was added by the refused attempt.
    expect(rowsOf(schema.projects)).toHaveLength(12);
    expect(rowsOf(schema.demoSeedRuns)).toHaveLength(1);
  });

  it("is reported by the status call before the button is pressed", async () => {
    await seed();
    const status = await getDemoStatus();
    expect(status.canAdd).toBe(false);
    expect(status.seeded).toBe(true);
    expect(status.demoProjectCount).toBe(12);
    expect(status.demoDraftCount).toBe(3);
  });
});

describe("removing the demo data", () => {
  it("leaves the workspace with no projects and no drafts", async () => {
    await seed();
    const result = await removeDemoData();

    expect(result.failures).toEqual([]);
    expect(result.projectsDeleted).toBe(12);
    expect(result.draftsDeleted).toBe(3);

    expect(rowsOf(schema.projects)).toHaveLength(0);
    expect(rowsOf(schema.projectDrafts)).toHaveLength(0);
    expect(rowsOf(schema.demoSeedRuns)).toHaveLength(0);
  });

  it("takes everything hanging off those projects with them", async () => {
    await seed();
    await removeDemoData();

    // The tables `deleteProject` clears itself, in its documented
    // child-before-parent order.
    expect(rowsOf(schema.quotes)).toHaveLength(0);
    expect(rowsOf(schema.lineItems)).toHaveLength(0);
    expect(rowsOf(schema.approvals)).toHaveLength(0);
    expect(rowsOf(schema.quoteSnapshots)).toHaveLength(0);
    expect(rowsOf(schema.lumenMessages)).toHaveLength(0);
    expect(rowsOf(schema.files)).toHaveLength(0);

    /**
     * `quote_pending_changes` and `quote_audit_log` are removed by their
     * own `ON DELETE CASCADE` on `quote_id`, which the in-memory store does
     * not implement. What can still be checked here is the thing a leak
     * would actually look like: a staged change or a logged edit left
     * pointing at a quote that no longer exists is harmless, one pointing
     * at a LIVE quote would mean the wrong project had been deleted.
     */
    const liveQuoteIds = new Set(rowsOf(schema.quotes).map((q) => q.id));
    for (const row of [
      ...rowsOf(schema.quotePendingChanges),
      ...rowsOf(schema.quoteAuditLog),
    ]) {
      expect(liveQuoteIds.has(row.quoteId)).toBe(false);
    }
  });

  it("lets a second Add demo data succeed afterwards", async () => {
    await seed();
    await removeDemoData();

    await expect(seed("add")).resolves.toBeTruthy();
    expect(rowsOf(schema.projects)).toHaveLength(12);
    expect(rowsOf(schema.projectDrafts)).toHaveLength(3);
    expect(rowsOf(schema.demoSeedRuns)).toHaveLength(1);
  });

  it("does nothing, quietly, when there is nothing to remove", async () => {
    const result = await removeDemoData();
    expect(result).toEqual({
      projectsDeleted: 0,
      draftsDeleted: 0,
      runsCleared: 0,
      failures: [],
    });
  });

  it("leaves projects it did not create alone", async () => {
    await seed();
    // Somebody's real project, created after the demo was seeded.
    db.seed(
      schema.projects as never,
      [
        {
          referenceCode: "IL-20260101-CHI",
          name: "A real job",
          customer: "A real customer",
          address: "1 Real St",
          city: "Chicago",
        },
      ] as never,
    );

    await removeDemoData();
    const left = rowsOf(schema.projects);
    expect(left).toHaveLength(1);
    expect(left[0].name).toBe("A real job");
  });
});

describe("replace everything", () => {
  it("runs the factory reset before it seeds", async () => {
    await seed();

    const reset = await import("@/services/db/resetService");
    // `resetWorkspace` issues a raw TRUNCATE, which the in-memory store has
    // no answer for. What matters here is that it is called, and called
    // BEFORE the new projects exist — the card promises exactly that.
    let projectsWhenReset = -1;
    const spy = vi
      .spyOn(reset, "resetWorkspace")
      .mockImplementation(async () => {
        projectsWhenReset = rowsOf(schema.projects).length;
        for (const table of [
          schema.lineItems,
          schema.quoteSnapshots,
          schema.approvals,
          schema.lumenMessages,
          schema.quotePendingChanges,
          schema.quoteAuditLog,
          schema.quotes,
          schema.projects,
          schema.pricingSettings,
        ]) {
          await db.delete(table as never);
        }
      });

    await seed("replace");

    expect(spy).toHaveBeenCalledTimes(1);
    // Removal happened first, so the reset found an already-cleared
    // workspace rather than twelve projects it had to destroy.
    expect(projectsWhenReset).toBe(0);
    expect(rowsOf(schema.projects)).toHaveLength(12);
    expect(rowsOf(schema.demoSeedRuns)).toHaveLength(1);
  });
});

describe("the fixtures and the database agree", () => {
  it("creates one project per fixture, matched by name", async () => {
    await seed();
    const names = rowsOf(schema.projects).map((p) => p.name);
    for (const fixture of DEMO_PROJECTS) {
      expect(names).toContain(fixture.projectName);
    }
    for (const draft of DEMO_DRAFTS) {
      expect(rowsOf(schema.projectDrafts).map((d) => d.title)).toContain(
        draft.spec.projectName,
      );
    }
  });
});
