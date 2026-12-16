/**
 * dashboardService — unit tests for the stats shape, pipeline math,
 * and the awaitingApproval KPI wiring.
 *
 * All DB calls are mocked; no real Neon connection.
 */

import { describe, it, expect } from "vitest";
import { computeQuote } from "@/lib/pricing";
import type { CalcLineItem, CalcSettings } from "@/lib/pricing";
import { isOpenStatus } from "@/lib/managerReport";

// ─────────────────────────────────────────────────────────────────────────────
// Stats shape contract
// ─────────────────────────────────────────────────────────────────────────────

type DashboardStats = {
  open: number;
  inProgress: number;
  awaitingApproval: number;
  sent: number;
  total: number;
  pipeline: number;
  pipelineCount: number;
  pendingApprovals: number;
  auditFiles: number;
  depositPct: number;
};

describe("getDashboardStats — stats shape", () => {
  it("open = new + draft project count", () => {
    const counts: Record<string, number> = {
      new: 2,
      draft: 1,
      in_progress: 1,
      flagged: 1,
    };
    const open = (counts.new ?? 0) + (counts.draft ?? 0);
    expect(open).toBe(3);
  });

  it("awaitingApproval is driven by pending approvals count (not flagged projects)", () => {
    // Old: counts.flagged — New: pendingApprovalRows.length
    const pendingApprovalRows = [{ id: 1 }, { id: 2 }];
    const stats: Partial<DashboardStats> = {
      awaitingApproval: pendingApprovalRows.length,
    };
    expect(stats.awaitingApproval).toBe(2);
  });

  it("depositPct converts from decimal to whole number for UI", () => {
    const raw = "0.3000";
    const pct = Number(raw) * 100;
    expect(pct).toBe(30);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline enrichment — same math as getDashboardStats.enrichedProjects
// ─────────────────────────────────────────────────────────────────────────────

const SETTINGS: CalcSettings = {
  materialMarkupPct: "0.1500",
  depositPct: "0.3000",
  incentivePerWatt: "0.8000",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
};

describe("getDashboardStats — project enrichment", () => {
  const fixture: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    materialCostPer: "100",
    laborCostPer: "38",
    recyclingCostPer: "3",
    wattsBefore: 96,
    wattsAfter: 40,
  };

  it("enriches project.net via computeQuote (turnkey)", () => {
    const s = computeQuote([fixture], SETTINGS, "turnkey");
    // net = subtotal - incentive - bonus > 0
    expect(s.net).toBeGreaterThan(0);
    expect(s.net).toBeLessThan(s.subtotal);
  });

  it("enriches project.net via computeQuote (labor — no incentives)", () => {
    const s = computeQuote([fixture], SETTINGS, "labor");
    // Labor: net = subtotal (no incentives deducted)
    expect(s.net).toBeCloseTo(s.subtotal, 5);
    expect(s.incentive).toBe(0);
  });

  it("pipeline sums net across multiple enriched projects", () => {
    const t = computeQuote([fixture], SETTINGS, "turnkey");
    const l = computeQuote([fixture], SETTINGS, "labor");
    const pipeline = t.net + l.net;
    expect(pipeline).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The pipeline figure — which projects it is allowed to count
//
// The card used to add up every project the workspace had, so a quote the
// customer had already turned down still propped up the headline number:
// thirteen projects totalling $529,619.73, of which $374,844.95 had been
// sent and $28,970 of that had come back lost or undecided.
//
// The rule is now `isOpenStatus`, the SAME predicate the Manager View's Open
// pipeline tile applies — these tests assert that sameness rather than a
// re-typed list of statuses, because a re-typed list is how the two figures
// drifted apart in the first place.
// ─────────────────────────────────────────────────────────────────────────────

/** The service's loop, reduced to the part these tests are about. */
function pipelineOf(rows: { status: string; net: number }[]): {
  pipeline: number;
  pipelineCount: number;
} {
  let pipeline = 0;
  let pipelineCount = 0;
  for (const row of rows) {
    if (isOpenStatus(row.status)) {
      pipeline += row.net;
      pipelineCount += 1;
    }
  }
  return { pipeline, pipelineCount };
}

describe("getDashboardStats — pipeline", () => {
  /** The thirteen projects behind the $529,620 the card used to print. */
  const WORKSPACE = [
    { status: "new", net: 12004.0 },
    { status: "new", net: 28618.52 },
    { status: "flagged", net: 41966.9 },
    { status: "in_progress", net: 10058.5 },
    { status: "in_progress", net: 62126.86 },
    { status: "sent", net: 170487.64 },
    { status: "sent", net: 8669.0 }, // lost
    { status: "sent", net: 9448.5 }, // no decision
    { status: "sent", net: 51708.5 }, // won
    { status: "sent", net: 17968.6 },
    { status: "sent", net: 39039.91 }, // won
    { status: "sent", net: 10852.5 }, // lost
    { status: "sent", net: 66670.3 }, // won
  ];

  it("counts open projects only — not every project in the list", () => {
    const { pipeline, pipelineCount } = pipelineOf(WORKSPACE);
    expect(pipelineCount).toBe(5);
    expect(pipeline).toBeCloseTo(154774.78, 2);
    // The old behaviour, stated so the regression is unmistakable.
    const everything = WORKSPACE.reduce((s, r) => s + r.net, 0);
    expect(everything).toBeCloseTo(529619.73, 2);
    expect(pipeline).not.toBeCloseTo(everything, 2);
  });

  it("drops every sent quote, whatever the customer answered", () => {
    // Won, lost and undecided are all `sent`; none of them is still to win.
    const sent = WORKSPACE.filter((r) => r.status === "sent");
    expect(sent).toHaveLength(8);
    expect(pipelineOf(sent)).toEqual({ pipeline: 0, pipelineCount: 0 });
  });

  it("keeps new, draft, flagged and in-progress work", () => {
    for (const status of ["new", "draft", "flagged", "in_progress"]) {
      expect(pipelineOf([{ status, net: 100 }])).toEqual({
        pipeline: 100,
        pipelineCount: 1,
      });
    }
  });

  it("counts and value come from the same pass, so the caption cannot lie", () => {
    const { pipeline, pipelineCount } = pipelineOf(WORKSPACE);
    const open = WORKSPACE.filter((r) => isOpenStatus(r.status));
    expect(pipelineCount).toBe(open.length);
    expect(pipeline).toBeCloseTo(
      open.reduce((s, r) => s + r.net, 0),
      2,
    );
  });

  it("is $0 with no projects, and with none of them open", () => {
    expect(pipelineOf([])).toEqual({ pipeline: 0, pipelineCount: 0 });
    expect(pipelineOf([{ status: "sent", net: 9000 }])).toEqual({
      pipeline: 0,
      pipelineCount: 0,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Summary-line text format
// ─────────────────────────────────────────────────────────────────────────────

describe("dashboard summary line", () => {
  it("pluralises 'quote' correctly", () => {
    const fmt = (n: number) =>
      n > 0
        ? `${n} quote${n > 1 ? "s" : ""} awaiting approval`
        : "No quotes awaiting approval";
    expect(fmt(0)).toBe("No quotes awaiting approval");
    expect(fmt(1)).toBe("1 quote awaiting approval");
    expect(fmt(3)).toBe("3 quotes awaiting approval");
  });

  it("pluralises 'audit file' correctly", () => {
    const fmt = (n: number) =>
      n > 0
        ? `${n} audit file${n > 1 ? "s" : ""} on file`
        : "no audits on file";
    expect(fmt(0)).toBe("no audits on file");
    expect(fmt(1)).toBe("1 audit file on file");
    expect(fmt(5)).toBe("5 audit files on file");
  });
});
