/**
 * src/lib/__tests__/demoWorkspace.test.ts
 *
 * The fixtures, checked without a database.
 *
 * Everything here is answerable from the fixture file plus the pure pricing
 * and projection code, which is the point: if the demo's money is wrong, or
 * a project stops demonstrating the thing it exists to demonstrate, that is a
 * failing test rather than something somebody notices on a screen share.
 *
 * The type-level check is the first one and the cheapest: every fixture's
 * `payload` is declared `ProjectIntakePayload`, so a field added to the
 * intake form breaks this file at compile time.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEMO_COUNTS,
  DEMO_DRAFTS,
  DEMO_ESTIMATORS,
  DEMO_PROJECTS,
  DEMO_SETTINGS,
  dateInDays,
  daysAgo,
  intakePayloadFor,
  sheetFor,
  type DemoProject,
} from "@/lib/demoWorkspace";
import { computeQuote, effectivePricingSettings } from "@/lib/pricing";
import { projectLineItems } from "@/lib/sheetModel";
import {
  EXPIRY_HORIZON_DAYS,
  LOSS_REASONS,
  PROJECT_STATUS_ORDER,
  UNDECIDED_STALE_DAYS,
  composeLossReason,
  normaliseLossReason,
} from "@/lib/managerReport";
import { findDuplicateMaterial } from "@/lib/duplicateMaterial";
import type { ProjectIntakePayload } from "@/services/db/projectIntakeService";

// ---------------------------------------------------------------------------
// The same arithmetic the app does, so the assertions below are about the
// fixtures rather than about a second implementation of the pricing.
// ---------------------------------------------------------------------------

const WORKSPACE_SETTINGS = {
  materialMarkupPct: DEMO_SETTINGS.materialMarkupPct,
  depositPct: DEMO_SETTINGS.depositPct,
  incentivePerWatt: DEMO_SETTINGS.incentivePerWatt,
  energyRatePerKwh: DEMO_SETTINGS.energyRatePerKwh,
  annualOperatingHours: DEMO_SETTINGS.annualOperatingHours,
  madeInIllinoisBonusPct: DEMO_SETTINGS.madeInIllinoisBonusPct,
};

function priceOf(project: DemoProject) {
  const lines = projectLineItems(project.sheet);
  const model = project.materialMode === "labor_only" ? "labor" : "turnkey";
  const settings = effectivePricingSettings(WORKSPACE_SETTINGS, {
    energyRatePerKwh: project.rates?.energyRatePerKwh ?? null,
    annualOperatingHours: project.rates?.annualOperatingHours ?? null,
    incentivePerWatt: project.rates?.incentivePerWatt ?? null,
  });
  return { lines, summary: computeQuote(lines as never, settings, model) };
}

function byKey(key: string): DemoProject {
  const found = DEMO_PROJECTS.find((p) => p.key === key);
  if (!found) throw new Error(`No demo project "${key}"`);
  return found;
}

// ---------------------------------------------------------------------------
// Nobody real is in the demo
// ---------------------------------------------------------------------------

/**
 * The fixture file, read as text so a name in a comment counts too.
 *
 * Resolved from the Vitest root (the project directory) rather than from
 * `import.meta.url`, which is not a `file:` URL once the test has been
 * transformed.
 */
const FIXTURE_SOURCE = readFileSync(
  resolve(process.cwd(), "src/lib/demoWorkspace.ts"),
  "utf8",
);

/**
 * The seeder and the card that drives it, read the same way.
 *
 * The fixtures are not the only thing that reaches the database. The seeder
 * composes strings of its own — audit descriptions, the serialised header
 * list, an approval's wording — and none of those appear in `FIXTURE_DATA`,
 * so a real name hardcoded there would be seeded while every fixture check
 * below still passed. The card is included because its copy is read by
 * whoever is deciding whether the demo is safe to show.
 */
const SEEDER_SOURCES: readonly {
  readonly path: string;
  readonly text: string;
}[] = [
  "src/services/db/demoSeedRunner.ts",
  "src/services/db/demoSeedService.ts",
  "src/components/settings/demo-seed-card.tsx",
].map((path) => ({
  path,
  text: readFileSync(resolve(process.cwd(), path), "utf8"),
}));

/** Everything the fixtures actually hand to the seeder, as one string. */
const FIXTURE_DATA = JSON.stringify({
  settings: DEMO_SETTINGS,
  estimators: DEMO_ESTIMATORS,
  projects: DEMO_PROJECTS,
  drafts: DEMO_DRAFTS,
});

/**
 * RFC 2606 reserves `example.com`, `example.net`, `example.org` and the
 * `.example` TLD precisely so that documentation and demos can name an
 * address that can never be registered, and therefore can never be
 * delivered to. Those are the only domains allowed in here.
 */
const RESERVED_EMAIL =
  /^[^@\s]+@(?:[a-z0-9-]+\.)*(?:example\.(?:com|net|org)|example)$/i;

/** The 555-0100 to 555-0199 block, reserved for fiction. */
const FICTIONAL_PHONE = /^(?:\(\d{3}\)\s*)?555-01\d{2}$/;

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_PATTERN = /(?:\(\d{3}\)\s*)?(?<!\d)\d{3}-\d{4}(?!\d)/g;

/**
 * Strings that must never appear in the fixture file again.
 *
 * This list is the whole point of the anonymisation: the demo used to carry
 * deliverable addresses at named organisations, and the app sends quotes by
 * email, so one demo click could put a quote in a stranger's inbox. Every
 * entry is here because it was really in the file. Do not "tidy it up" —
 * a shorter list is a list that stops catching something.
 */
const DENYLIST: readonly { readonly text: string; readonly why: string }[] = [
  // ── The real contractor's own letterhead ────────────────────────────────
  {
    text: "Candela Systems",
    why: "the real company; the demo letterhead must be an invented one",
  },
  {
    text: "candelasystems",
    why: "the real company's domain, as used in its email and website",
  },
  {
    text: "4555 N. Elston",
    why: "the real company's street address",
  },
  {
    text: "(773) 794-1150",
    why: "the real company's phone; a demo must not be reachable on a real line",
  },

  // ── The three estimators: real people at the real company ───────────────
  { text: "Ryan Richter", why: "a real estimator" },
  { text: "Scott Mendelsohn", why: "a real estimator" },
  { text: "Todd Mendelsohn", why: "a real estimator" },

  // ── The twelve original customers: all real organisations ───────────────
  { text: "Chicago Park District", why: "real municipal body (two projects)" },
  { text: "Sheffield Parking Partners", why: "real customer" },
  { text: "Tootsie Roll", why: "real company and trademark" },
  { text: "Midway Logistics", why: "real customer" },
  { text: "Belmont Central Partners", why: "real customer" },
  { text: "Saint John Church of God", why: "a real, named congregation" },
  { text: "Related Midwest", why: "real developer" },
  { text: "Chicago Public Schools", why: "real school district" },
  { text: "Northside College Prep", why: "a real school" },
  { text: "Lavin & Associates", why: "real customer" },
  { text: "Evanston Subaru", why: "real dealership, and a trademark" },
  { text: "Wicker Park Family Dental", why: "a real dental practice" },
  { text: "Northwest Storage Holdings", why: "real customer, on a draft" },
  { text: "Pulaski Auto Spa", why: "real customer, on a draft" },

  // ── The deliverable contact domains ─────────────────────────────────────
  { text: "cps.edu", why: "deliverable address at a real school district" },
  {
    text: "chicagoparkdistrict.com",
    why: "deliverable at a real park district",
  },
  { text: "tootsie.com", why: "deliverable at a real manufacturer" },
  { text: "relatedmidwest.com", why: "deliverable at a real developer" },
  { text: "evanstonsubaru.com", why: "deliverable at a real dealership" },
  { text: "stjohncog.org", why: "deliverable at a real church office" },
  {
    text: "wickerparkdental.com",
    why: "deliverable at a real dental practice",
  },
  { text: "lavinassoc.com", why: "deliverable at a real firm" },
  { text: "sheffieldparking.com", why: "deliverable at a real operator" },
  { text: "midwaylogistics.com", why: "deliverable at a real operator" },
  { text: "belmontcentral.com", why: "deliverable at a real landlord" },
  { text: "nwstorage.com", why: "deliverable at a real operator" },
  { text: "pulaskiautospa.com", why: "deliverable at a real operator" },

  // ── The utility ─────────────────────────────────────────────────────────
  {
    text: "ComEd",
    why: "a real utility; a demo shown to other prospects should not imply a relationship with one",
  },
];

describe("no real identity can get back into the fixtures", () => {
  it("writes every email at a reserved, undeliverable domain", () => {
    const addresses = [
      DEMO_SETTINGS.companyEmail,
      ...Object.values(DEMO_ESTIMATORS).map((e) => e.email),
      ...DEMO_PROJECTS.flatMap((p) => [
        p.contactEmail,
        p.estimator?.email ?? "",
      ]),
      ...DEMO_DRAFTS.flatMap((d) => [
        d.spec.contactEmail,
        d.spec.estimator?.email ?? "",
        d.owner.email,
      ]),
    ].filter(Boolean);

    expect(addresses.length).toBeGreaterThan(15);
    for (const address of addresses) {
      expect(address, `${address} is not a reserved domain`).toMatch(
        RESERVED_EMAIL,
      );
    }
  });

  it("writes no other address anywhere in the file, comments included", () => {
    for (const match of FIXTURE_SOURCE.match(EMAIL_PATTERN) ?? []) {
      expect(match, `${match} is not a reserved domain`).toMatch(
        RESERVED_EMAIL,
      );
    }
  });

  it("writes every phone number in the 555-01xx range reserved for fiction", () => {
    const numbers = FIXTURE_SOURCE.match(PHONE_PATTERN) ?? [];
    // The company phone, at least — if the match count ever drops to zero
    // this test would pass by finding nothing.
    expect(numbers.length).toBeGreaterThan(0);
    for (const number of numbers) {
      expect(number, `${number} is not a 555-01xx number`).toMatch(
        FICTIONAL_PHONE,
      );
    }
    expect(DEMO_SETTINGS.companyPhone).toMatch(FICTIONAL_PHONE);
  });

  it("keeps the company website on a reserved domain too", () => {
    expect(DEMO_SETTINGS.companyWebsite).toMatch(
      /(^|\.)example\.(?:com|net|org)$/i,
    );
  });

  it("carries none of the denylisted names, in a field or in a comment", () => {
    const source = FIXTURE_SOURCE.toLowerCase();
    for (const entry of DENYLIST) {
      expect(
        source.includes(entry.text.toLowerCase()),
        `"${entry.text}" is back in demoWorkspace.ts — ${entry.why}`,
      ).toBe(false);
    }
  });

  it("carries none of them in the data the seeder writes either", () => {
    const data = FIXTURE_DATA.toLowerCase();
    for (const entry of DENYLIST) {
      expect(
        data.includes(entry.text.toLowerCase()),
        `"${entry.text}" would be seeded into the database — ${entry.why}`,
      ).toBe(false);
    }
  });

  it("carries none of them in the seeder's own strings", () => {
    // The fixtures are not the only thing that reaches the database — see
    // `SEEDER_SOURCES`. A name hardcoded in the seeder would be written to a
    // real workspace while every check above still passed.
    for (const { path, text } of SEEDER_SOURCES) {
      const source = text.toLowerCase();
      for (const entry of DENYLIST) {
        expect(
          source.includes(entry.text.toLowerCase()),
          `"${entry.text}" is in ${path} — ${entry.why}`,
        ).toBe(false);
      }
    }
  });

  it("lets the seeder write no deliverable address or real phone either", () => {
    for (const { path, text } of SEEDER_SOURCES) {
      for (const match of text.match(EMAIL_PATTERN) ?? []) {
        expect(match, `${match} in ${path} is not a reserved domain`).toMatch(
          RESERVED_EMAIL,
        );
      }
      for (const number of text.match(PHONE_PATTERN) ?? []) {
        expect(number, `${number} in ${path} is not a 555-01xx number`).toMatch(
          FICTIONAL_PHONE,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------

describe("the fixtures are valid intake payloads", () => {
  it("every project's payload is a ProjectIntakePayload", () => {
    // The assignment is the test — `tsc` refuses this file if a fixture
    // stops satisfying the type the New Project form submits.
    const payloads: ProjectIntakePayload[] = DEMO_PROJECTS.map(
      (p) => p.payload,
    );
    expect(payloads).toHaveLength(12);
  });

  it("carries an intake snapshot, which is what keeps it off the legacy path", () => {
    // `projectColumnsFromIntake` writes `intake_snapshot` only when the
    // payload has one. Without it every demo project would be reconciled
    // from its quote the first time somebody opened the form.
    for (const project of DEMO_PROJECTS) {
      expect(project.payload.intakeSnapshot).toBeTruthy();
    }
  });

  it("derives lineItems from the same rows as the snapshot", () => {
    for (const project of DEMO_PROJECTS) {
      const snapshotRows = project.payload.intakeSnapshot?.rows ?? [];
      expect(project.payload.lineItems).toHaveLength(snapshotRows.length);
      project.payload.lineItems.forEach((line, i) => {
        expect(line.description).toBe(snapshotRows[i].description);
        expect(line.qty).toBe(snapshotRows[i].qty);
        expect(line.wattsBefore).toBe(snapshotRows[i].wattsBefore);
      });
    }
  });

  it("is rebuilt identically from its spec — no hidden state", () => {
    for (const project of DEMO_PROJECTS) {
      expect(sheetFor(project)).toEqual(project.sheet);
      expect(intakePayloadFor(project)).toEqual(project.payload);
    }
  });

  it("gives every row a unique, stable id", () => {
    const ids = DEMO_PROJECTS.flatMap((p) => p.sheet.rows.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith("row-"))).toBe(true);
  });
});

describe("the money reads on a chart", () => {
  it("lands between about $9k and $180k with no outlier", () => {
    const nets = DEMO_PROJECTS.map((p) => priceOf(p).summary.net);
    expect(Math.min(...nets)).toBeGreaterThan(8_000);
    expect(Math.max(...nets)).toBeLessThan(180_000);
    // No single project worth more than half the workspace: one bar that
    // tall makes every other bar unreadable, which is the whole reason the
    // numbers were chosen rather than invented.
    const total = nets.reduce((a, b) => a + b, 0);
    expect(Math.max(...nets)).toBeLessThan(total / 2);
  });

  it("never prices a job below zero", () => {
    for (const project of DEMO_PROJECTS) {
      expect(priceOf(project).summary.net).toBeGreaterThan(0);
    }
  });

  it("keeps every incentive smaller than the job it is against", () => {
    for (const project of DEMO_PROJECTS) {
      const { summary } = priceOf(project);
      expect(summary.incentive + summary.bonus).toBeLessThan(summary.subtotal);
    }
  });
});

describe("each project demonstrates what it is there for", () => {
  it("Riverbend is the hero: full wattage, real incentive, strong payback", () => {
    const { summary } = priceOf(byKey("riverbend-center"));
    expect(summary.linesMissingWattage).toBe(0);
    expect(summary.incentive).toBeGreaterThan(15_000);
    expect(summary.simplePaybackYears).not.toBeNull();
    expect(summary.simplePaybackYears as number).toBeLessThan(4);
    expect(summary.markupPct).toBeCloseTo(0.15, 4);
  });

  it("Union Street Parking prices at its own energy rate, hours and $/W", () => {
    const project = byKey("union-street-parking");
    expect(project.rates).toEqual({
      energyRatePerKwh: 0.1385,
      annualOperatingHours: 8760,
      incentivePerWatt: 0.65,
    });
    const { summary } = priceOf(project);
    // A garage lit around the clock pays back fastest in the workspace —
    // which is the point of showing the override at all.
    expect(summary.simplePaybackYears as number).toBeLessThan(2);
  });

  it("Clearmont is the biggest job and has been undecided long enough to be stale", () => {
    const project = byKey("clearmont-foods");
    const nets = DEMO_PROJECTS.map((p) => priceOf(p).summary.net);
    expect(priceOf(project).summary.net).toBe(Math.max(...nets));
    expect(project.outcome).toBeUndefined();
    expect(project.sentDaysAgo as number).toBeGreaterThan(UNDECIDED_STALE_DAYS);
  });

  it("populates the Expiring and Expired tiles with quotes that have not gone out", () => {
    // `classifyExpiry` returns "sent" for anything already sent, on purpose —
    // a sent quote's validity is the customer's problem. So the two projects
    // that demonstrate those tiles have to be unsent, or the tiles read zero.
    const expiring = byKey("northgate-logistics");
    expect(expiring.validUntilInDays).toBeGreaterThan(0);
    expect(expiring.validUntilInDays).toBeLessThanOrEqual(EXPIRY_HORIZON_DAYS);
    expect(expiring.quoteStatus).not.toBe("sent");
    expect(expiring.projectStatus).not.toBe("sent");

    const expired = byKey("grove-street");
    expect(expired.validUntilInDays).toBeLessThan(0);
    expect(expired.quoteStatus).not.toBe("sent");
    expect(expired.projectStatus).not.toBe("sent");
  });

  it("Fairview is sent, lapsed and undecided — the outcome nudge", () => {
    const fairview = byKey("fairview-retail");
    expect(fairview.quoteStatus).toBe("sent");
    expect(fairview.validUntilInDays).toBeLessThan(0);
    expect(fairview.outcome).toBeUndefined();
  });

  it("Fairview is quoted under the markup its project asks for", () => {
    const project = byKey("fairview-retail");
    const { summary } = priceOf(project);
    expect(summary.markupPct).not.toBeNull();
    expect(summary.markupPct as number).toBeLessThan(
      Number(project.marginTargetPct),
    );
  });

  it("Granite Falls carries a rewritten pricing formula on every fixture line", () => {
    const project = byKey("granite-falls");
    const { lines } = priceOf(project);
    const fixtures = lines.filter((l) => l.kind === "fixture");
    expect(fixtures.length).toBeGreaterThan(0);
    // An override on every fixture is what puts the project in "Priced by a
    // sheet formula" and puts the adjustment row on the quote.
    expect(fixtures.every((l) => l.unitPriceOverride != null)).toBe(true);
    expect(
      project.sheet.columns.some((c) => c.key === "col_demo_kwh_saved"),
    ).toBe(true);
  });

  it("the labor-only jobs charge no material and earn no wattage incentive", () => {
    for (const key of ["harbor-point-downlights", "parkside-service-bays"]) {
      const project = byKey(key);
      expect(project.materialMode).toBe("labor_only");
      const { summary } = priceOf(project);
      expect(summary.materials).toBe(0);
      expect(summary.materialCost).toBe(0);
      expect(summary.incentive).toBe(0);
      expect(summary.bonus).toBe(0);
    }
  });

  it("Westbrook Fieldhouse fires both quality checks on purpose", () => {
    const project = byKey("westbrook-fieldhouse");
    const { lines, summary } = priceOf(project);

    // 1. A line nobody measured.
    expect(summary.linesMissingWattage).toBe(1);

    // 2. A job-wide charge that restates the grid's material cost, checked
    //    with the app's own rule rather than by eye.
    const materialTotal = lines
      .filter((l) => l.kind === "fixture")
      .reduce(
        (sum, l) => sum + Number(l.materialCostPer ?? 0) * Number(l.qty),
        0,
      );
    const charges = lines
      .filter((l) => l.kind === "equipment")
      .map((l) => ({
        id: l.sheetRowId,
        label: l.description,
        amount: Number(l.unitPrice ?? 0),
      }));
    const findings = findDuplicateMaterial(
      charges,
      materialTotal,
      lines
        .filter((l) => l.kind === "fixture")
        .flatMap((l) => [l.description, l.ledRetrofit]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].match).toBe("amount");
  });

  it("leaves the quality checks alone on every other project", () => {
    for (const project of DEMO_PROJECTS) {
      if (project.key === "westbrook-fieldhouse") continue;
      const { lines, summary } = priceOf(project);
      expect(summary.linesMissingWattage).toBe(0);

      const materialTotal =
        project.materialMode === "labor_only"
          ? 0
          : lines
              .filter((l) => l.kind === "fixture")
              .reduce(
                (sum, l) =>
                  sum + Number(l.materialCostPer ?? 0) * Number(l.qty),
                0,
              );
      const charges = lines
        .filter((l) => l.kind === "equipment")
        .map((l) => ({
          id: l.sheetRowId,
          label: l.description,
          amount: Number(l.unitPrice ?? 0),
        }));
      expect(
        findDuplicateMaterial(
          charges,
          materialTotal,
          lines
            .filter((l) => l.kind === "fixture")
            .flatMap((l) => [l.description, l.ledRetrofit]),
        ),
      ).toEqual([]);
    }
  });

  it("names no job-wide charge like a credit", () => {
    // A budget or additional item worded "rebate"/"incentive" is charged to
    // the customer, which is its own quality finding. Only Westbrook Fieldhouse is
    // supposed to be carrying a finding.
    for (const project of DEMO_PROJECTS) {
      for (const item of project.sheet.additionalItems) {
        expect(item.label).not.toMatch(/incentive|rebate|discount|credit/i);
      }
    }
  });
});

describe("the workspace tells a story", () => {
  it("spreads creation across roughly five months", () => {
    const ages = DEMO_PROJECTS.map((p) => p.createdDaysAgo);
    expect(Math.min(...ages)).toBeLessThan(14);
    expect(Math.max(...ages)).toBeGreaterThan(130);
  });

  it("sends after creating and decides after sending", () => {
    for (const project of DEMO_PROJECTS) {
      if (project.sentDaysAgo != null) {
        expect(project.sentDaysAgo).toBeLessThan(project.createdDaysAgo);
      }
      if (project.outcome) {
        expect(project.sentDaysAgo).toBeDefined();
        expect(project.outcome.decidedDaysAgo).toBeLessThan(
          project.sentDaysAgo as number,
        );
      }
    }
  });

  it("only records an outcome on a quote that was sent", () => {
    // `recordQuoteOutcome` refuses an outcome on an unsent quote, so a
    // fixture that tried would fail at seed time rather than here.
    for (const project of DEMO_PROJECTS) {
      if (project.outcome) expect(project.quoteStatus).toBe("sent");
    }
  });

  it("has three wins, two losses with different reasons and one no-decision", () => {
    const outcomes = DEMO_PROJECTS.map((p) => p.outcome).filter(
      (o): o is NonNullable<typeof o> => Boolean(o),
    );
    expect(outcomes.filter((o) => o.outcome === "won")).toHaveLength(3);
    expect(outcomes.filter((o) => o.outcome === "no_decision")).toHaveLength(1);

    const losses = outcomes.filter((o) => o.outcome === "lost");
    expect(losses).toHaveLength(2);
    const reasons = losses.map((l) => l.reasonId);
    expect(new Set(reasons).size).toBe(2);
    for (const reason of reasons) {
      expect(LOSS_REASONS.map((r) => r.id)).toContain(reason);
    }
  });

  it("leaves a real undecided count, one of it stale", () => {
    const sentUndecided = DEMO_PROJECTS.filter(
      (p) => p.quoteStatus === "sent" && !p.outcome,
    );
    expect(sentUndecided.length).toBeGreaterThanOrEqual(2);
    expect(
      sentUndecided.filter((p) => (p.sentDaysAgo ?? 0) > UNDECIDED_STALE_DAYS)
        .length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("gives the three estimators different workloads and leaves exactly one project unassigned", () => {
    const counts = new Map<string, number>();
    let unassigned = 0;
    for (const project of DEMO_PROJECTS) {
      if (!project.estimator) {
        unassigned += 1;
        continue;
      }
      counts.set(
        project.estimator.name,
        (counts.get(project.estimator.name) ?? 0) + 1,
      );
    }
    expect(unassigned).toBe(1);
    expect(counts.size).toBe(3);
    // Different, not equal: an estimator table where everybody has four is a
    // table with nothing to say.
    expect(new Set(counts.values()).size).toBeGreaterThan(1);
    for (const person of Object.values(DEMO_ESTIMATORS)) {
      expect(counts.get(person.name)).toBeGreaterThan(0);
    }
  });

  it("covers every project status the twelve are described as having", () => {
    const statuses = new Set(DEMO_PROJECTS.map((p) => p.projectStatus));
    expect(statuses).toContain("new");
    expect(statuses).toContain("in_progress");
    expect(statuses).toContain("flagged");
    expect(statuses).toContain("sent");
    for (const status of statuses) {
      expect(PROJECT_STATUS_ORDER).toContain(status);
    }
  });

  it("has one pending approval, one approved and one returned for changes", () => {
    const approvals = DEMO_PROJECTS.map((p) => p.approval).filter(
      (a): a is NonNullable<typeof a> => Boolean(a),
    );
    expect(approvals.map((a) => a.resolution).sort()).toEqual([
      "approved",
      "changes",
      "pending",
    ]);
    const pending = approvals.find((a) => a.resolution === "pending");
    expect(pending?.createdDaysAgo).toBe(4);
    expect(pending?.resolvedDaysAgo).toBeUndefined();
    for (const resolved of approvals.filter(
      (a) => a.resolution !== "pending",
    )) {
      expect(resolved.resolvedDaysAgo).toBeDefined();
      expect(resolved.resolvedDaysAgo as number).toBeLessThanOrEqual(
        resolved.createdDaysAgo,
      );
    }
  });

  it("keeps each approval's resolution consistent with the project's status", () => {
    // `approveApproval` drives the project to "sent" and
    // `requestChangesApproval` to "in_progress". A fixture that disagreed
    // would be silently overwritten at seed time.
    for (const project of DEMO_PROJECTS) {
      if (project.approval?.resolution === "approved") {
        expect(project.projectStatus).toBe("sent");
      }
      if (project.approval?.resolution === "changes") {
        expect(project.projectStatus).toBe("in_progress");
      }
      if (project.approval?.resolution === "pending") {
        expect(project.projectStatus).toBe("flagged");
      }
    }
  });

  it("spreads the audit log over ten weeks and shows Lumen being adopted", () => {
    const entries = DEMO_PROJECTS.flatMap((p) => p.audit);
    expect(entries.length).toBeGreaterThanOrEqual(20);
    expect(Math.max(...entries.map((e) => e.daysAgo))).toBeGreaterThan(70);

    const recent = entries.filter((e) => e.daysAgo <= 35);
    const older = entries.filter((e) => e.daysAgo > 70);
    const share = (list: typeof entries) =>
      list.filter((e) => e.source === "lumen").length / list.length;
    // The chart is supposed to show a trend, not a flat block.
    expect(share(recent)).toBeGreaterThan(share(older));

    const sources = new Set(entries.map((e) => e.source));
    expect(sources).toContain("manual");
    expect(sources).toContain("form");
    expect(sources).toContain("lumen");
  });

  it("attributes every change to one of the three estimators", () => {
    const names = Object.values(DEMO_ESTIMATORS).map((e) => e.name);
    for (const entry of DEMO_PROJECTS.flatMap((p) => p.audit)) {
      expect(names).toContain(entry.by.name);
    }
  });

  it("opens Lumen with a conversation on two projects", () => {
    const withChat = DEMO_PROJECTS.filter((p) => (p.chat?.length ?? 0) > 0);
    expect(withChat).toHaveLength(2);
    for (const project of withChat) {
      // A transcript that starts with the assistant reads as the app talking
      // to itself.
      expect(project.chat?.[0].role).toBe("user");
      expect((project.chat?.length ?? 0) % 2).toBe(0);
    }
  });

  it("stages exactly one AI proposal, against rows that exist", () => {
    const staged = DEMO_PROJECTS.filter((p) => p.pendingProposal);
    expect(staged).toHaveLength(1);
    for (const op of staged[0].pendingProposal?.ops ?? []) {
      expect(op.rowIndex).toBeGreaterThanOrEqual(1);
      expect(op.rowIndex).toBeLessThanOrEqual(staged[0].rows.length);
      expect(op.newValue).not.toBe(op.oldValue);
    }
  });

  it("takes a couple of versions on the hero project", () => {
    expect(byKey("riverbend-center").snapshots).toHaveLength(2);
    expect(DEMO_COUNTS.snapshots).toBe(2);
  });
});

describe("the drafts are a backlog", () => {
  it("has one from yesterday and two abandoned months ago", () => {
    expect(DEMO_DRAFTS).toHaveLength(3);
    const ages = DEMO_DRAFTS.map((d) => d.updatedDaysAgo).sort((a, b) => a - b);
    expect(ages[0]).toBe(1);
    expect(ages[1]).toBeGreaterThan(60);
    expect(ages[2]).toBeGreaterThan(120);
  });

  it("carries real sheets, not empty ones", () => {
    for (const draft of DEMO_DRAFTS) {
      const sheet = sheetFor(draft.spec);
      expect(sheet.rows.length).toBeGreaterThan(1);
      expect(sheet.rows.every((r) => r.description.trim())).toBe(true);
      expect(sheet.projectName).toBeTruthy();
    }
  });
});

describe("dates are offsets, resolved at seed time", () => {
  it("daysAgo counts back from the reference date", () => {
    const now = new Date("2026-06-15T12:00:00.000Z");
    expect(daysAgo(0, now).toISOString()).toBe(now.toISOString());
    expect(daysAgo(30, now).toISOString().slice(0, 10)).toBe("2026-05-16");
  });

  it("dateInDays goes forwards and backwards", () => {
    const now = new Date("2026-06-15T12:00:00.000Z");
    expect(dateInDays(9, now)).toBe("2026-06-24");
    expect(dateInDays(-6, now)).toBe("2026-06-09");
  });

  it("holds no absolute date anywhere in the fixtures", () => {
    // Everything is an offset, so a workspace seeded in March and demoed in
    // June still has a full trend line. A literal year in the data would be
    // the thing that broke that.
    const serialised = JSON.stringify(
      DEMO_PROJECTS.map((p) => ({ sheet: p.sheet, audit: p.audit })),
    );
    expect(serialised).not.toMatch(/\b20\d{2}-\d{2}-\d{2}\b/);
  });
});

describe("the loss reasons group the way the chart expects", () => {
  it("composes to a label the manager report can bucket", () => {
    // The stored column is free text; `composeLossReason` is what puts the
    // chosen label at the front of it and `normaliseLossReason` is what
    // reads it back. The fixtures have to survive that round trip or the
    // loss chart files both losses under "Other".
    for (const project of DEMO_PROJECTS) {
      if (project.outcome?.outcome !== "lost") continue;
      const stored = composeLossReason(
        project.outcome.reasonId,
        project.outcome.note,
      );
      expect(normaliseLossReason(stored)).toBe(project.outcome.reasonId);
    }
  });
});

describe("the counts the card promises", () => {
  it("are derived from the fixtures, so they cannot drift", () => {
    expect(DEMO_COUNTS.projects).toBe(DEMO_PROJECTS.length);
    expect(DEMO_COUNTS.drafts).toBe(DEMO_DRAFTS.length);
    expect(DEMO_COUNTS.approvals).toBe(3);
    expect(DEMO_COUNTS.chats).toBe(2);
    expect(DEMO_COUNTS.estimators).toBe(3);
    expect(DEMO_COUNTS.fixtures).toBeGreaterThan(2000);
  });
});
