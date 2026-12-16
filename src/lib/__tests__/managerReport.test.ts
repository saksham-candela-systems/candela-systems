/**
 * src/lib/__tests__/managerReport.test.ts
 *
 * The Manager View's decisions, pinned.
 *
 * Every case here is one a manager would notice and nobody would catch by
 * reading the page: a name that merges into the wrong person, a median that
 * is really a mean, a nine-day-old quote that says it is fresh, an expired
 * quote counted as one still worth chasing, a labor-only job appearing in a
 * list of wattage gaps it has nothing to do with, and a chart that does not
 * add up to the tile above it.
 */

import { describe, expect, it } from "vitest";
import {
  AGEING_BUCKETS,
  ageingBucket,
  AUDIT_SOURCE_ORDER,
  belowMarkupTarget,
  buildActivityWeeks,
  buildEstimatorRows,
  buildLossReasons,
  canSeeManagerView,
  categoricalVarFor,
  classifyExpiry,
  composeLossReason,
  countsWattageGap,
  daysBetween,
  ESTIMATOR_FALLBACK_ORDER,
  estimatorKey,
  EXPIRY_HORIZON_DAYS,
  formatRate,
  isStaleUndecided,
  LOSS_REASON_SEPARATOR,
  LOSS_REASONS,
  type ManagerProjectRow,
  median,
  mergeNote,
  MIN_PROJECTS_FOR_TRENDS,
  monthKey,
  normaliseLossReason,
  PROJECT_STATUS_ORDER,
  resolveEstimatorNames,
  rollUpByStatus,
  showsTrends,
  UNASSIGNED_KEY,
  UNASSIGNED_LABEL,
  UNDECIDED_STALE_DAYS,
  weekStart,
  weeksBetween,
  winRate,
} from "@/lib/managerReport";
import { computeQuote, type CalcSettings } from "@/lib/pricing";

// ---------------------------------------------------------------------------
// Estimator identity
// ---------------------------------------------------------------------------

describe("estimatorKey", () => {
  it("prefers email, lower-cased and trimmed", () => {
    expect(
      estimatorKey({
        estimatorEmail: "  Todd.Marks@Candela.com ",
        estimatorName: "Todd Marks",
      }),
    ).toBe("todd.marks@candela.com");
  });

  it("falls back to the typed name when there is no email", () => {
    expect(estimatorKey({ estimatorName: " Scott Bell " })).toBe("scott bell");
  });

  it("falls back to the project's creator when the quote has neither", () => {
    expect(estimatorKey({}, { createdBy: "Shubham" })).toBe("shubham");
  });

  it("keys unowned work to 'unassigned' rather than dropping it", () => {
    expect(estimatorKey(null, null)).toBe(UNASSIGNED_KEY);
    expect(estimatorKey({ estimatorName: "   " }, { createdBy: "" })).toBe(
      UNASSIGNED_KEY,
    );
  });

  it("treats a blank string as absent, not as a name", () => {
    // A form that submits "" must not create an estimator whose name is empty
    // — that row would sit in the table looking like a real person.
    expect(estimatorKey({ estimatorEmail: "", estimatorName: "Scott" })).toBe(
      "scott",
    );
  });

  it("declares its fallback order, so the service's SQL can be read against it", () => {
    expect([...ESTIMATOR_FALLBACK_ORDER]).toEqual([
      "estimatorEmail",
      "estimatorName",
      "createdBy",
    ]);
  });

  it("merges spellings of one name onto one key", () => {
    const keys = ["Shubham", "shubham", " SHUBHAM ", "Shubham "].map((name) =>
      estimatorKey({ estimatorName: name }),
    );
    expect(new Set(keys).size).toBe(1);
  });

  it("does NOT merge two people who share a name but not a mailbox", () => {
    // Email wins precisely so this case stays two rows.
    const a = estimatorKey({
      estimatorEmail: "mike.a@x.com",
      estimatorName: "Mike",
    });
    const b = estimatorKey({
      estimatorEmail: "mike.b@x.com",
      estimatorName: "Mike",
    });
    expect(a).not.toBe(b);
  });
});

describe("resolveEstimatorNames — merge and warn", () => {
  it("reports every spelling behind a merged key", () => {
    const naming = resolveEstimatorNames([
      { key: "shubham", name: "Shubham" },
      { key: "shubham", name: "shubham" },
      { key: "shubham", name: "SHUBHAM" },
    ]);
    const row = naming.get("shubham");
    expect(row?.spellings).toHaveLength(3);
    expect(mergeNote(row!)).toBe("3 spellings merged");
  });

  it("says nothing when the data is tidy", () => {
    const naming = resolveEstimatorNames([
      { key: "scott bell", name: "Scott Bell" },
      { key: "scott bell", name: "Scott Bell" },
    ]);
    expect(mergeNote(naming.get("scott bell")!)).toBeNull();
  });

  it("shows the best-cased spelling somebody actually typed", () => {
    const naming = resolveEstimatorNames([
      { key: "shubham", name: "shubham" },
      { key: "shubham", name: "shubham" },
      { key: "shubham", name: "Shubham" },
    ]);
    // Mixed case beats the more frequent all-lower-case one: the point is to
    // print a name, not to print the majority vote.
    expect(naming.get("shubham")?.displayName).toBe("Shubham");
  });

  it("prefers a name over an email address for display", () => {
    const naming = resolveEstimatorNames([
      { key: "todd@x.com", name: "todd@x.com" },
      { key: "todd@x.com", name: "Todd Marks" },
    ]);
    expect(naming.get("todd@x.com")?.displayName).toBe("Todd Marks");
  });

  it("labels the unassigned bucket in words, never as the raw key", () => {
    const naming = resolveEstimatorNames([{ key: UNASSIGNED_KEY, name: null }]);
    expect(naming.get(UNASSIGNED_KEY)?.displayName).toBe(UNASSIGNED_LABEL);
  });
});

// ---------------------------------------------------------------------------
// Median
// ---------------------------------------------------------------------------

describe("median", () => {
  it("takes the middle of an odd count", () => {
    expect(median([9, 1, 5])).toBe(5);
  });

  it("averages the two middles of an even count", () => {
    expect(median([1, 5, 9, 11])).toBe(7);
  });

  it("returns the single element of a one-element set", () => {
    expect(median([4])).toBe(4);
  });

  it("is null for nothing at all", () => {
    expect(median([])).toBeNull();
  });

  it("ignores a stale outlier that would drag a mean", () => {
    // Four jobs went out in about a week; one sat for a year. The mean is 76
    // days and says the team is broken. The median says eight.
    const days = [7, 8, 8, 9, 350];
    expect(median(days)).toBe(8);
    const mean = days.reduce((a, b) => a + b, 0) / days.length;
    expect(mean).toBeGreaterThan(70);
  });

  it("drops non-finite values rather than poisoning the result", () => {
    expect(median([1, Number.NaN, 3])).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Ageing buckets
// ---------------------------------------------------------------------------

describe("ageingBucket", () => {
  it("is inclusive at the bottom of each band", () => {
    expect(ageingBucket(6)).toBe("fresh");
    expect(ageingBucket(7)).toBe("week");
    expect(ageingBucket(29)).toBe("week");
    expect(ageingBucket(30)).toBe("month");
    expect(ageingBucket(89)).toBe("month");
    expect(ageingBucket(90)).toBe("stale");
  });

  it("puts day zero and a future date in the first band", () => {
    expect(ageingBucket(0)).toBe("fresh");
    expect(ageingBucket(-3)).toBe("fresh");
  });

  it("treats an unknown age as fresh rather than as the worst case", () => {
    // Overstating decay on a project nobody can date would send a manager
    // chasing something that may be a day old.
    expect(ageingBucket(null)).toBe("fresh");
  });

  it("has bands in ascending order with no gaps", () => {
    const mins = AGEING_BUCKETS.map((b) => b.minDays);
    expect(mins).toEqual([...mins].sort((a, b) => a - b));
    expect(mins[0]).toBe(0);
  });
});

describe("daysBetween", () => {
  it("truncates to whole elapsed days", () => {
    expect(daysBetween("2026-03-01T00:00:00Z", "2026-03-09T23:00:00Z")).toBe(8);
  });

  it("is null when either end is missing", () => {
    expect(daysBetween(null, "2026-03-01")).toBeNull();
    expect(daysBetween("2026-03-01", undefined)).toBeNull();
  });

  it("reads a bare date as UTC midnight, so it cannot slip a day", () => {
    expect(daysBetween("2026-03-01", "2026-03-02")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Expiring versus expired
// ---------------------------------------------------------------------------

describe("classifyExpiry", () => {
  const asOf = "2026-03-10T12:00:00Z";

  it("calls a quote inside the horizon 'expiring'", () => {
    expect(classifyExpiry("2026-03-20", asOf, "draft")).toBe("expiring");
  });

  it("includes the last day of the horizon", () => {
    expect(classifyExpiry("2026-03-24", asOf, "draft")).toBe("expiring");
    expect(EXPIRY_HORIZON_DAYS).toBe(14);
  });

  it("calls a quote past its date 'expired', not 'expiring'", () => {
    // These are the two the tile keeps apart: one is a call to make, the
    // other has to be re-priced before it can go anywhere.
    expect(classifyExpiry("2026-03-09", asOf, "draft")).toBe("expired");
    expect(classifyExpiry("2026-01-01", asOf, "flagged")).toBe("expired");
  });

  it("calls yesterday expired and today expiring", () => {
    expect(classifyExpiry("2026-03-10", asOf, "draft")).toBe("expiring");
    expect(classifyExpiry("2026-03-09", asOf, "draft")).toBe("expired");
  });

  it("leaves a comfortably valid quote alone", () => {
    expect(classifyExpiry("2026-06-01", asOf, "draft")).toBe("ok");
  });

  it("excludes a sent quote whatever its date says", () => {
    expect(classifyExpiry("2026-01-01", asOf, "sent")).toBe("sent");
    expect(classifyExpiry("2026-03-12", asOf, "sent")).toBe("sent");
  });

  it("has nothing to say about a quote with no validity date", () => {
    expect(classifyExpiry(null, asOf, "draft")).toBe("none");
  });
});

// ---------------------------------------------------------------------------
// The wattage-gap count means one thing
// ---------------------------------------------------------------------------

describe("countsWattageGap", () => {
  const settings: CalcSettings = {
    materialMarkupPct: 0.15,
    depositPct: 0.3,
    incentivePerWatt: 0.8,
    energyRatePerKwh: 0.123,
    annualOperatingHours: 4160,
    madeInIllinoisBonusPct: 0.1,
  };

  it("never counts a labor-only quote whose wattage is complete", () => {
    // A labor-only job earns no watt-based incentive at all — `computeQuote`
    // zeroes it — which makes it tempting to sweep these in as "incentive
    // priced at zero". That would make the count mean two things, and the
    // manager chasing it would find nothing wrong with half the list.
    const summary = computeQuote(
      [
        {
          kind: "fixture",
          qty: 10,
          laborCostPer: 40,
          wattsBefore: 96,
          wattsAfter: 40,
        },
        {
          kind: "fixture",
          qty: 4,
          laborCostPer: 40,
          wattsBefore: 64,
          wattsAfter: 29,
        },
      ],
      settings,
      "labor",
    );
    expect(summary.wattIncentive).toBe(0);
    expect(summary.linesMissingWattage).toBe(0);
    expect(countsWattageGap(summary)).toBe(false);
  });

  it("counts a labor-only quote that really is missing wattage", () => {
    const summary = computeQuote(
      [
        {
          kind: "fixture",
          qty: 10,
          laborCostPer: 40,
          wattsBefore: 96,
          wattsAfter: 40,
        },
        { kind: "fixture", qty: 4, laborCostPer: 40 },
      ],
      settings,
      "labor",
    );
    expect(summary.linesMissingWattage).toBe(1);
    expect(countsWattageGap(summary)).toBe(true);
  });

  it("does not count an all-equipment quote, which has no fixture lines", () => {
    const summary = computeQuote(
      [{ kind: "equipment", qty: 1, unitPrice: 1600 }],
      settings,
      "turnkey",
    );
    expect(summary.fixtureLineCount).toBe(0);
    expect(countsWattageGap(summary)).toBe(false);
  });

  it("counts a half-measured line: a before with no after says nothing", () => {
    const summary = computeQuote(
      [{ kind: "fixture", qty: 3, materialCostPer: 40, wattsBefore: 96 }],
      settings,
      "turnkey",
    );
    expect(countsWattageGap(summary)).toBe(true);
  });
});

describe("belowMarkupTarget", () => {
  it("flags a quote written under its project's target", () => {
    expect(belowMarkupTarget(0.15, "0.20")).toBe(true);
  });

  it("leaves a quote at or above target alone", () => {
    expect(belowMarkupTarget(0.2, "0.20")).toBe(false);
    expect(belowMarkupTarget(0.25, "0.20")).toBe(false);
  });

  it("is not a finding when there is no target to miss", () => {
    expect(belowMarkupTarget(0.05, null)).toBe(false);
    expect(belowMarkupTarget(0.05, "")).toBe(false);
    expect(belowMarkupTarget(0.05, "0")).toBe(false);
  });

  it("is not a finding when there is no material to mark up", () => {
    // `computeQuote` returns null rather than 0 here, deliberately.
    expect(belowMarkupTarget(null, "0.20")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The chart adds up to the tile
// ---------------------------------------------------------------------------

const row = (over: Partial<ManagerProjectRow> = {}): ManagerProjectRow => ({
  projectId: 1,
  quoteId: 1,
  referenceCode: "IL-1",
  name: "Warehouse",
  status: "new",
  grandTotal: 1000,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-03-01T00:00:00Z",
  sentAt: null,
  validUntil: null,
  outcome: null,
  outcomeReason: null,
  decidedAt: null,
  estimatorKey: "shubham",
  estimatorDisplayName: "Shubham",
  lastActivityAt: null,
  ...over,
});

describe("rollUpByStatus", () => {
  const rows = [
    row({ projectId: 1, status: "new", grandTotal: 1000.01 }),
    row({ projectId: 2, status: "draft", grandTotal: 2500.5 }),
    row({ projectId: 3, status: "flagged", grandTotal: 333.33 }),
    row({ projectId: 4, status: "in_progress", grandTotal: 99.99 }),
    row({ projectId: 5, status: "sent", grandTotal: 42_000.17 }),
    row({ projectId: 6, status: "new", grandTotal: 0 }),
  ];

  it("sums to the totals shown overall", () => {
    const result = rollUpByStatus(rows);
    const summedCount = result.byStatus.reduce((s, r) => s + r.count, 0);
    const summedValue = result.byStatus.reduce((s, r) => s + r.value, 0);
    expect(summedCount).toBe(result.totalCount);
    expect(Math.round(summedValue * 100)).toBe(
      Math.round(result.totalValue * 100),
    );
  });

  it("holds even when every figure has awkward cents", () => {
    const awkward = Array.from({ length: 37 }, (_, i) =>
      row({
        projectId: i,
        status: PROJECT_STATUS_ORDER[i % 5],
        grandTotal: i * 33.337,
      }),
    );
    const result = rollUpByStatus(awkward);
    const summed = result.byStatus.reduce((s, r) => s + r.value, 0);
    expect(Math.round(summed * 100)).toBe(Math.round(result.totalValue * 100));
  });

  it("keeps the workflow order, not the order of the data", () => {
    expect(rollUpByStatus(rows).byStatus.map((r) => r.status)).toEqual(
      PROJECT_STATUS_ORDER,
    );
  });

  it("shows every stage even when nothing is in it", () => {
    const result = rollUpByStatus([row({ status: "sent" })]);
    expect(result.byStatus).toHaveLength(PROJECT_STATUS_ORDER.length);
    expect(result.byStatus.find((r) => r.status === "new")?.count).toBe(0);
  });

  it("still counts a status nobody declared, rather than losing it", () => {
    const result = rollUpByStatus([
      row({ status: "archived" as never, grandTotal: 500 }),
      row({ status: "new", grandTotal: 100 }),
    ]);
    expect(result.totalCount).toBe(2);
    expect(result.totalValue).toBe(600);
    expect(result.byStatus.reduce((s, r) => s + r.value, 0)).toBe(600);
  });
});

describe("buildEstimatorRows", () => {
  const asOf = "2026-03-10T00:00:00Z";
  const rows = [
    row({
      projectId: 1,
      estimatorKey: "shubham",
      estimatorDisplayName: "Shubham",
      status: "new",
      grandTotal: 1000,
    }),
    row({
      projectId: 2,
      estimatorKey: "shubham",
      estimatorDisplayName: "shubham",
      status: "flagged",
      grandTotal: 2000,
      updatedAt: "2026-01-01T00:00:00Z",
    }),
    row({
      projectId: 3,
      estimatorKey: "shubham",
      estimatorDisplayName: "SHUBHAM",
      status: "sent",
      grandTotal: 9000,
      sentAt: "2026-02-02T00:00:00Z",
    }),
    row({
      projectId: 4,
      estimatorKey: "scott bell",
      estimatorDisplayName: "Scott Bell",
      status: "draft",
      grandTotal: 5000,
    }),
    row({
      projectId: 5,
      estimatorKey: UNASSIGNED_KEY,
      estimatorDisplayName: null,
      status: "new",
      grandTotal: 700,
    }),
  ];

  it("sums every estimator's open value to the open pipeline", () => {
    // The verification a manager does by hand: the bars beside the table have
    // to add up to the tile at the top.
    const estimators = buildEstimatorRows(rows, asOf);
    const openPipeline = rows
      .filter((r) => r.status !== "sent")
      .reduce((s, r) => s + r.grandTotal, 0);
    expect(estimators.reduce((s, e) => s + e.openValue, 0)).toBe(openPipeline);
  });

  it("sorts by open value, biggest first", () => {
    expect(buildEstimatorRows(rows, asOf).map((e) => e.key)).toEqual([
      "scott bell",
      "shubham",
      UNASSIGNED_KEY,
    ]);
  });

  it("keeps unowned work as its own row rather than hiding it", () => {
    const unassigned = buildEstimatorRows(rows, asOf).find(
      (e) => e.key === UNASSIGNED_KEY,
    );
    expect(unassigned?.displayName).toBe(UNASSIGNED_LABEL);
    expect(unassigned?.openValue).toBe(700);
  });

  it("reports the spellings behind a merged row", () => {
    const shubham = buildEstimatorRows(rows, asOf).find(
      (e) => e.key === "shubham",
    );
    expect(shubham?.spellings).toHaveLength(3);
    expect(
      mergeNote({
        key: "shubham",
        displayName: "Shubham",
        spellings: shubham!.spellings,
      }),
    ).toBe("3 spellings merged");
  });

  it("excludes sent work from open value and counts it as sent", () => {
    const shubham = buildEstimatorRows(rows, asOf).find(
      (e) => e.key === "shubham",
    );
    expect(shubham?.openValue).toBe(3000);
    expect(shubham?.sentInRange).toBe(1);
    expect(shubham?.sentValue).toBe(9000);
  });

  it("reports the OLDEST untouched open project, not the newest", () => {
    const shubham = buildEstimatorRows(rows, asOf).find(
      (e) => e.key === "shubham",
    );
    expect(shubham?.oldestUntouchedDays).toBe(68); // 1 Jan → 10 Mar
  });

  it("shows the key when two rows would otherwise read the same name", () => {
    // Two people called Mike, kept apart by email — correct, and on screen
    // it produced two rows both labelled "Mike" with nothing to choose
    // between them. Caught in the browser, not by a unit test.
    const twoMikes = buildEstimatorRows(
      [
        row({
          projectId: 1,
          estimatorKey: "mike.a@x.com",
          estimatorDisplayName: "Mike",
        }),
        row({
          projectId: 2,
          estimatorKey: "mike.b@x.com",
          estimatorDisplayName: "Mike",
        }),
      ],
      asOf,
    );
    expect(twoMikes.map((e) => e.keyHint).sort()).toEqual([
      "mike.a@x.com",
      "mike.b@x.com",
    ]);
  });

  it("stays out of the way when every name is unique", () => {
    expect(
      buildEstimatorRows(rows, asOf).every((e) => e.keyHint === null),
    ).toBe(true);
  });

  it("never labels the unassigned row with its own key", () => {
    // "Unassigned unassigned" helps nobody.
    const both = buildEstimatorRows(
      [
        row({
          projectId: 1,
          estimatorKey: UNASSIGNED_KEY,
          estimatorDisplayName: null,
        }),
        row({
          projectId: 2,
          estimatorKey: "x",
          estimatorDisplayName: UNASSIGNED_LABEL,
        }),
      ],
      asOf,
    );
    expect(both.find((e) => e.key === UNASSIGNED_KEY)?.keyHint).toBeNull();
  });

  it("takes the latest activity across all of an estimator's quotes", () => {
    const withActivity = buildEstimatorRows(
      [
        row({ projectId: 1, lastActivityAt: "2026-02-01T00:00:00Z" }),
        row({ projectId: 2, lastActivityAt: "2026-03-05T00:00:00Z" }),
        row({ projectId: 3, lastActivityAt: null }),
      ],
      asOf,
    );
    expect(withActivity[0].lastActivityAt).toBe("2026-03-05T00:00:00Z");
  });
});

// ---------------------------------------------------------------------------
// Outcome: what the customer did
// ---------------------------------------------------------------------------

describe("winRate", () => {
  it("is NULL when nothing has been decided, not zero", () => {
    // The distinction the whole tile rests on. A workspace that has decided
    // nothing has not lost everything, and "0%" is a statement about
    // performance the data does not support.
    expect(winRate(0, 0)).toBeNull();
    expect(winRate(0, 0)).not.toBe(0);
  });

  it("is never NaN", () => {
    // The obvious implementation — won / (won + lost) — returns NaN here,
    // and NaN formats as "NaN%" on a tile a director is reading.
    expect(Number.isNaN(winRate(0, 0) as number)).toBe(false);
    expect(formatRate(winRate(0, 0))).toBe("—");
  });

  it("is 100% with only wins", () => {
    expect(winRate(4, 0)).toBe(1);
    expect(formatRate(winRate(4, 0))).toBe("100%");
  });

  it("is 0% with only losses — which is a real answer, unlike no data", () => {
    expect(winRate(0, 3)).toBe(0);
    expect(formatRate(winRate(0, 3))).toBe("0%");
  });

  it("rounds to whole percent for display", () => {
    expect(formatRate(winRate(2, 1))).toBe("67%");
  });
});

describe("no_decision", () => {
  const settingsRows = [
    row({ projectId: 1, sentAt: "2026-02-01T00:00:00Z", outcome: "won" }),
    row({ projectId: 2, sentAt: "2026-02-01T00:00:00Z", outcome: "lost" }),
    row({
      projectId: 3,
      sentAt: "2026-02-01T00:00:00Z",
      outcome: "no_decision",
    }),
    row({ projectId: 4, sentAt: "2026-02-01T00:00:00Z", outcome: null }),
  ];

  it("is excluded from the rate but counted separately", () => {
    // A customer who went quiet did not choose a competitor. Folding these
    // into losses would make the rate a measure of how diligently outcomes
    // get recorded rather than of how often we win.
    const [e] = buildEstimatorRows(settingsRows, "2026-03-01T00:00:00Z");
    expect(e.won).toBe(1);
    expect(e.lost).toBe(1);
    expect(winRate(e.won, e.lost)).toBe(0.5);
    expect(e.undecided).toBe(1); // only the null one
  });

  it("is not the same thing as an unrecorded outcome", () => {
    const [e] = buildEstimatorRows(settingsRows, "2026-03-01T00:00:00Z");
    // Four sent quotes: won, lost, no_decision, and one nobody has touched.
    // Only the last is "awaiting a decision".
    expect(e.sentInRange).toBe(4);
    expect(e.undecided).toBe(1);
  });

  it("does not count an unsent quote as awaiting a decision", () => {
    // It is waiting on us, not on a customer.
    const [e] = buildEstimatorRows(
      [row({ projectId: 1, sentAt: null, outcome: null })],
      "2026-03-01T00:00:00Z",
    );
    expect(e.undecided).toBe(0);
  });
});

describe("median days from sent to decision", () => {
  const span = (sent: string, decided: string) => daysBetween(sent, decided);

  it("handles an even count", () => {
    const days = [
      span("2026-01-01", "2026-01-05"), //  4
      span("2026-01-01", "2026-01-11"), // 10
      span("2026-02-01", "2026-02-21"), // 20
      span("2026-03-01", "2026-03-03"), //  2
    ].filter((d): d is number => d != null);
    expect(days.sort((a, b) => a - b)).toEqual([2, 4, 10, 20]);
    expect(median(days)).toBe(7); // (4 + 10) / 2
  });

  it("is null when nothing has been decided", () => {
    expect(median([])).toBeNull();
  });

  it("excludes a decision dated before the send rather than clamping it", () => {
    // A negative span is a data-entry error. Clamping it to 0 would drag
    // the median towards a fiction; dropping it leaves the median a fact
    // about the quotes that were entered correctly.
    const raw = [
      span("2026-01-01", "2026-01-11"),
      span("2026-02-10", "2026-02-01"),
    ];
    const usable = raw.filter((d): d is number => d != null && d >= 0);
    expect(usable).toEqual([10]);
    expect(median(usable)).toBe(10);
  });
});

describe("a decision outside the range", () => {
  it("is excluded from the rate", () => {
    // The service filters on `decidedAt` before this maths runs; what is
    // pinned here is that the filter is on the DECISION date and not on
    // when the project was created or sent — a quote created in January,
    // sent in March and won in May belongs to May.
    const decided = [
      { decidedAt: "2026-05-02T00:00:00Z", outcome: "won" },
      { decidedAt: "2026-01-02T00:00:00Z", outcome: "won" },
      { decidedAt: "2026-05-20T00:00:00Z", outcome: "lost" },
    ];
    const from = "2026-05-01";
    const to = "2026-05-31";
    const inRange = decided.filter(
      (d) => d.decidedAt >= from && d.decidedAt <= `${to}T23:59:59.999Z`,
    );
    expect(inRange).toHaveLength(2);
    const won = inRange.filter((d) => d.outcome === "won").length;
    const lost = inRange.filter((d) => d.outcome === "lost").length;
    expect(winRate(won, lost)).toBe(0.5); // not 2/3
  });
});

describe("isStaleUndecided", () => {
  const asOf = "2026-03-31T12:00:00Z";

  it("nags past thirty days", () => {
    expect(isStaleUndecided("2026-02-01", null, asOf)).toBe(true);
    expect(UNDECIDED_STALE_DAYS).toBe(30);
  });

  it("leaves a recent one alone, including exactly on the boundary", () => {
    expect(isStaleUndecided("2026-03-25", null, asOf)).toBe(false);
    expect(isStaleUndecided("2026-03-01T12:00:00Z", null, asOf)).toBe(false); // 30 days
    expect(isStaleUndecided("2026-02-28T12:00:00Z", null, asOf)).toBe(true); // 31
  });

  it("says nothing about a quote that HAS an outcome, however old", () => {
    expect(isStaleUndecided("2020-01-01", "won", asOf)).toBe(false);
    expect(isStaleUndecided("2020-01-01", "no_decision", asOf)).toBe(false);
  });

  it("says nothing about a quote that was never sent", () => {
    expect(isStaleUndecided(null, null, asOf)).toBe(false);
  });
});

describe("loss reasons", () => {
  it("groups a chosen reason with the same reason typed by hand", () => {
    const rows = buildLossReasons([
      { reason: "Price", value: 100 },
      { reason: "price", value: 200 },
      { reason: `Price${LOSS_REASON_SEPARATOR}20% over ABC`, value: 300 },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "price", count: 3, value: 600 });
  });

  it("orders by count, biggest first", () => {
    const rows = buildLossReasons([
      { reason: "Timing", value: 1 },
      { reason: "Price", value: 1 },
      { reason: "Price", value: 1 },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["price", "timing"]);
  });

  it("always sorts Other last, however big it is", () => {
    // "Other" is not a reason, it is the absence of one. Ranking it by size
    // would bury the reasons somebody can act on underneath it.
    const rows = buildLossReasons([
      { reason: "went with their cousin", value: 1 },
      { reason: "no idea", value: 1 },
      { reason: "budget vanished", value: 1 },
      { reason: "Price", value: 1 },
    ]);
    expect(rows[rows.length - 1].id).toBe("other");
    expect(rows[0].id).toBe("price");
  });

  it("keeps the words behind Other, so the list can be improved", () => {
    const rows = buildLossReasons([
      { reason: "went with their cousin", value: 1 },
    ]);
    expect(rows[0].sample).toEqual(["went with their cousin"]);
  });

  it("puts a lost quote with no reason in Other rather than dropping it", () => {
    const rows = buildLossReasons([{ reason: null, value: 500 }]);
    expect(rows[0]).toMatchObject({ id: "other", count: 1, value: 500 });
  });
});

describe("composeLossReason", () => {
  it("stores the label alone when nothing was typed", () => {
    expect(composeLossReason("competitor", "  ")).toBe("Lost to a competitor");
  });

  it("joins the label and the note with the documented separator", () => {
    expect(composeLossReason("price", "20% over ABC")).toBe(
      `Price${LOSS_REASON_SEPARATOR}20% over ABC`,
    );
  });

  it("round-trips through normaliseLossReason", () => {
    for (const reason of LOSS_REASONS) {
      const stored = composeLossReason(reason.id, "some note");
      expect(normaliseLossReason(stored)).toBe(reason.id);
    }
  });

  it("keeps free text with no reason chosen, and files it under Other", () => {
    const stored = composeLossReason(null, "went with their cousin");
    expect(stored).toBe("went with their cousin");
    expect(normaliseLossReason(stored)).toBe("other");
  });

  it("is null when nothing at all was given", () => {
    expect(composeLossReason(null, "")).toBeNull();
    expect(normaliseLossReason(null)).toBe("other");
  });
});

describe("buildEstimatorRows — outcomes", () => {
  it("counts won, lost and undecided per person and sums won value", () => {
    const rows = buildEstimatorRows(
      [
        row({
          projectId: 1,
          estimatorKey: "a",
          estimatorDisplayName: "A",
          status: "sent",
          sentAt: "2026-01-01T00:00:00Z",
          outcome: "won",
          grandTotal: 1000,
        }),
        row({
          projectId: 2,
          estimatorKey: "a",
          estimatorDisplayName: "A",
          status: "sent",
          sentAt: "2026-01-01T00:00:00Z",
          outcome: "won",
          grandTotal: 2500,
        }),
        row({
          projectId: 3,
          estimatorKey: "a",
          estimatorDisplayName: "A",
          status: "sent",
          sentAt: "2026-01-01T00:00:00Z",
          outcome: "lost",
          grandTotal: 800,
        }),
        row({
          projectId: 4,
          estimatorKey: "a",
          estimatorDisplayName: "A",
          status: "sent",
          sentAt: "2026-01-01T00:00:00Z",
          outcome: null,
          grandTotal: 400,
        }),
      ],
      "2026-03-01T00:00:00Z",
    );
    expect(rows[0]).toMatchObject({
      won: 2,
      lost: 1,
      undecided: 1,
      wonValue: 3500,
    });
  });

  it("leaves outcomes out of open value — a won job is not open work", () => {
    const rows = buildEstimatorRows(
      [
        row({
          projectId: 1,
          status: "sent",
          sentAt: "2026-01-01T00:00:00Z",
          outcome: "won",
          grandTotal: 9000,
        }),
        row({ projectId: 2, status: "new", grandTotal: 1000 }),
      ],
      "2026-03-01T00:00:00Z",
    );
    expect(rows[0].openValue).toBe(1000);
    expect(rows[0].wonValue).toBe(9000);
  });
});

// ---------------------------------------------------------------------------
// Colour follows the entity, never its rank
// ---------------------------------------------------------------------------

describe("categoricalVarFor", () => {
  it("gives a fixed-order entity the same slot every time", () => {
    expect(categoricalVarFor("flagged", PROJECT_STATUS_ORDER)).toBe(
      categoricalVarFor("flagged", PROJECT_STATUS_ORDER),
    );
    expect(categoricalVarFor("new", PROJECT_STATUS_ORDER)).toBe("var(--cat-1)");
  });

  it("does not repaint the others when one is filtered out", () => {
    // The colour is a function of the name, not of the position in the data,
    // so removing Scott from the chart leaves Shubham exactly as he was.
    const before = ["shubham", "scott bell", "unassigned"].map((k) =>
      categoricalVarFor(k),
    );
    const after = ["shubham", "unassigned"].map((k) => categoricalVarFor(k));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[2]);
  });

  it("is stable across loads for a free-text name", () => {
    expect(categoricalVarFor("todd@candela.com")).toBe(
      categoricalVarFor("todd@candela.com"),
    );
  });
});

// ---------------------------------------------------------------------------
// Weeks, months and the empty state
// ---------------------------------------------------------------------------

describe("weekStart", () => {
  it("snaps to Monday", () => {
    expect(weekStart("2026-03-11T15:00:00Z")).toBe("2026-03-09"); // Wed → Mon
    expect(weekStart("2026-03-09T00:00:00Z")).toBe("2026-03-09"); // Mon → Mon
    expect(weekStart("2026-03-08T23:59:00Z")).toBe("2026-03-02"); // Sun → prev Mon
  });
});

describe("weeksBetween", () => {
  it("includes the quiet weeks, so a gap reads as a gap", () => {
    const weeks = weeksBetween("2026-03-01", "2026-03-29");
    expect(weeks).toEqual([
      "2026-02-23",
      "2026-03-02",
      "2026-03-09",
      "2026-03-16",
      "2026-03-23",
    ]);
  });

  it("refuses to draw five years of bars for a mis-typed range", () => {
    expect(weeksBetween("1990-01-01", "2026-01-01").length).toBeLessThanOrEqual(
      260,
    );
  });
});

describe("buildActivityWeeks", () => {
  it("gives every week every source, even at zero", () => {
    const weeks = buildActivityWeeks(
      [{ weekStart: "2026-03-09", source: "lumen", changeSets: 4 }],
      "2026-03-02",
      "2026-03-15",
    );
    expect(weeks).toHaveLength(2);
    for (const week of weeks) {
      for (const source of AUDIT_SOURCE_ORDER) {
        expect(typeof week[source]).toBe("number");
      }
    }
    expect(weeks.find((w) => w.weekStart === "2026-03-09")?.lumen).toBe(4);
    expect(weeks.find((w) => w.weekStart === "2026-03-02")?.lumen).toBe(0);
  });

  it("totals the sources it shows", () => {
    const weeks = buildActivityWeeks(
      [
        { weekStart: "2026-03-09", source: "lumen", changeSets: 4 },
        { weekStart: "2026-03-09", source: "form", changeSets: 2 },
      ],
      "2026-03-09",
      "2026-03-12",
    );
    expect(weeks[0].total).toBe(6);
  });

  it("ignores a source nobody declared rather than inventing a band", () => {
    const weeks = buildActivityWeeks(
      [{ weekStart: "2026-03-09", source: "telepathy", changeSets: 9 }],
      "2026-03-09",
      "2026-03-12",
    );
    expect(weeks[0].total).toBe(0);
  });
});

describe("monthKey", () => {
  it("is YYYY-MM", () => {
    expect(monthKey("2026-03-11T15:00:00Z")).toBe("2026-03");
  });
});

describe("showsTrends", () => {
  it("suppresses the time series on a three-project workspace", () => {
    expect(showsTrends(3)).toBe(false);
    expect(showsTrends(MIN_PROJECTS_FOR_TRENDS - 1)).toBe(false);
  });

  it("shows them once there is enough to draw", () => {
    expect(showsTrends(MIN_PROJECTS_FOR_TRENDS)).toBe(true);
    expect(showsTrends(40)).toBe(true);
  });
});

describe("canSeeManagerView", () => {
  it("is true only when the workspace has switched it on", () => {
    expect(canSeeManagerView({ managerViewEnabled: true })).toBe(true);
  });

  it("is false when the workspace has switched it off", () => {
    expect(canSeeManagerView({ managerViewEnabled: false })).toBe(false);
  });

  it("hides it rather than guessing when the settings are absent", () => {
    // A first load, a failed fetch, or no database at all. Defaulting to
    // shown would flash the link on and then take it away.
    expect(canSeeManagerView(null)).toBe(false);
    expect(canSeeManagerView(undefined)).toBe(false);
  });

  it("hides it for a row saved before the column existed", () => {
    // `managerViewEnabled` absent is not the same as `false`, but there is
    // no answer to read, so the gate is closed either way. The column's own
    // default of true is what makes an upgraded workspace keep its page.
    expect(canSeeManagerView({})).toBe(false);
    expect(canSeeManagerView({ managerViewEnabled: null })).toBe(false);
  });

  it("is strict about `true` — nothing truthy sneaks past", () => {
    expect(
      canSeeManagerView({
        managerViewEnabled: 1,
      } as unknown as { managerViewEnabled?: boolean | null }),
    ).toBe(false);
  });
});
