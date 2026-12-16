/**
 * src/lib/quoteAnalyzer.ts
 *
 * Pure, deterministic quote analysis — no AI call required.
 * Produces a ranked list of actionable suggestions grounded in
 * the live computeQuote() numbers and pricing settings.
 *
 * Category detection (from project model + scope text):
 *   labor-only        → model === "labor"
 *   turnkey-exterior  → scope/buildingType matches exterior keywords
 *   turnkey-tenant    → scope/buildingType matches tenant keywords
 *   turnkey-interior  → default turnkey
 *
 * Works on the client (safe to import in React components).
 * Call with the PROPOSED items so pending changes are reflected.
 */

import type { LineItem, Project, Quote } from "@/server/db/schema";
import {
  DUPLICATE_MATERIAL_HEADLINE,
  duplicateMaterialDetail,
  findDuplicateMaterial,
} from "@/lib/duplicateMaterial";
import type { QuoteSummary } from "@/lib/pricing";
import type { VirtualLineItem, PendingOp } from "@/lib/pendingOps";

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

export type SuggestionCategory =
  | "margin"
  | "incentive"
  | "labor"
  | "equipment"
  | "anomaly"
  | "competitive";

export type LumenSuggestion = {
  id: string;
  category: SuggestionCategory;
  /** One-liner — use **bold** for numbers */
  headline: string;
  /** Concrete explanation with why it matters */
  detail: string;
  /** Button label if this is directly actionable */
  actionLabel: string | null;
  /** Pre-computed ops that can be staged without an AI call */
  ops: PendingOp[] | null;
};

export type QuoteAnalysis = {
  suggestions: LumenSuggestion[];
  /** True when no problems found */
  isHealthy: boolean;
  /** For the propoer system prompt — current category */
  category: ProjectCategory;
};

export type ProjectCategory =
  | "turnkey-interior"
  | "turnkey-exterior"
  | "turnkey-tenant"
  | "labor-only";

// Settings subset used by analyzer
export type AnalyzerSettings = {
  materialMarkupPct: string | number;
  laborBilledRate: string | number;
  laborLoadedCost: string | number;
  minutesPerFixture: number;
  incentivePerWatt: string | number;
  madeInIllinoisBonusPct: string | number;
  depositPct: string | number;
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

function usd(n: number) {
  return USD.format(n);
}

function pct(n: number) {
  return `${(n * 100).toFixed(1)}%`;
}

function num(v: string | number | null | undefined): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Category detection
// ─────────────────────────────────────────────────────────────────────────────

export function detectCategory(project: Project): ProjectCategory {
  if (project.model === "labor") return "labor-only";
  const text = (
    (project.scope ?? "") +
    " " +
    (project.buildingType ?? "") +
    " " +
    (project.name ?? "")
  ).toLowerCase();
  if (
    /exterior|parking.?lot|canopy|shoebox|wall.?pack|pole.?(light|fixture)|outdoor/i.test(
      text,
    )
  )
    return "turnkey-exterior";
  if (/tenant|fit.?out|suite|office.?reno|tio\b/i.test(text))
    return "turnkey-tenant";
  return "turnkey-interior";
}

// ─────────────────────────────────────────────────────────────────────────────
// Main entry point
// ─────────────────────────────────────────────────────────────────────────────

export function analyzeQuote(
  project: Project,
  _quote: Quote,
  items: (LineItem | VirtualLineItem)[],
  summary: QuoteSummary,
  settings: AnalyzerSettings,
): QuoteAnalysis {
  const category = detectCategory(project);
  const suggestions: LumenSuggestion[] = [];

  const fixtureItems = items.filter((i) => i.kind === "fixture");
  const equipmentItems = items.filter((i) => i.kind === "equipment");
  const scheduleCount = fixtureItems.reduce((s, i) => s + i.qty, 0);
  const isTurnkey = category !== "labor-only";

  const laborLoadedCost = num(settings.laborLoadedCost);
  const laborBilledRate = num(settings.laborBilledRate);
  const minsPerFixture = num(settings.minutesPerFixture) || 25;
  const incentiveRate = num(settings.incentivePerWatt);
  const bonusRate = num(settings.madeInIllinoisBonusPct);
  const markupPct = num(settings.materialMarkupPct);

  // ── Universal: wattage anomalies ─────────────────────────────────────────

  const noSavingsRows = fixtureItems.filter(
    (fi) =>
      num(fi.wattsBefore) > 0 && num(fi.wattsAfter) >= num(fi.wattsBefore),
  );
  if (noSavingsRows.length > 0) {
    const first = noSavingsRows[0];
    suggestions.push({
      id: "anomaly-watts",
      category: "anomaly",
      headline: `**${first.description}** shows no watt reduction (${first.wattsBefore}W → ${first.wattsAfter}W)`,
      detail: `LED retrofit should use fewer watts. Affects ${noSavingsRows.length} row${noSavingsRows.length > 1 ? "s" : ""} — energy savings and ComEd incentive will be understated.`,
      actionLabel: null,
      ops: null,
    });
  }

  // Missing wattage on turnkey (affects incentive calc)
  if (isTurnkey) {
    const missingWatts = fixtureItems.filter(
      (fi) => !num(fi.wattsBefore) || !num(fi.wattsAfter),
    );
    if (missingWatts.length > 0 && noSavingsRows.length === 0) {
      suggestions.push({
        id: "anomaly-zero-watts",
        category: "anomaly",
        headline: `**${missingWatts.length} fixture row${missingWatts.length > 1 ? "s are" : " is"} missing wattage data** — savings/incentive understated`,
        detail:
          "Fill in watts-before and watts-after to capture the full kW reduction and ComEd incentive credit.",
        actionLabel: null,
        ops: null,
      });
    }
  }

  // Fixture count mismatch
  const projectCount = project.fixtureCount ?? 0;
  if (projectCount > 0 && scheduleCount > 0 && scheduleCount !== projectCount) {
    suggestions.push({
      id: "anomaly-count",
      category: "anomaly",
      headline: `Fixture count mismatch: schedule totals **${scheduleCount}**, project says **${projectCount}**`,
      detail:
        "The line-item quantities don't add up to the project fixture count. Edit the quote to reconcile.",
      actionLabel: null,
      ops: null,
    });
  }

  // ── LABOR-ONLY ────────────────────────────────────────────────────────────

  if (category === "labor-only") {
    // Material cost on labor-only lines
    const withMaterials = fixtureItems.filter(
      (fi) => num(fi.materialCostPer) > 0,
    );
    if (withMaterials.length > 0) {
      const ops: PendingOp[] = withMaterials.map((fi) => ({
        type: "update_line_field" as const,
        lineItemId: fi.id,
        lineDescription: fi.description,
        field: "materialCostPer" as const,
        oldValue: num(fi.materialCostPer),
        newValue: 0,
      }));
      suggestions.push({
        id: "anomaly-labor-materials",
        category: "anomaly",
        headline: `**${withMaterials.length} line${withMaterials.length > 1 ? "s" : ""}** ha${withMaterials.length > 1 ? "ve" : "s"} material cost on a labor-only quote`,
        detail: `Labor-only jobs should have $0 material cost. Found on: ${withMaterials
          .slice(0, 2)
          .map((f) => f.description)
          .join(", ")}${withMaterials.length > 2 ? "…" : ""}.`,
        actionLabel: "Zero out material costs",
        ops,
      });
    }

    // Missing recycling / haul-off
    const hasRecycling = equipmentItems.some((ei) =>
      /recycl|haul|disposal/i.test(ei.description),
    );
    if (!hasRecycling && fixtureItems.length > 0) {
      suggestions.push({
        id: "equipment-recycling",
        category: "equipment",
        headline:
          "No recycling / haul-off line — typical for labor-only installs",
        detail:
          "ESCO/labor-only projects usually include a fluorescent lamp & ballast recycling haul-off. Standard: $600–$800.",
        actionLabel: "Add recycling haul-off ($650)",
        ops: [
          {
            type: "add_line",
            tempId: `new-recycling-haul`,
            kind: "equipment",
            description: "Fluorescent Lamp & Ballast Recycling Haul-off",
            ledRetrofit: null,
            qty: 1,
            laborCostPer: null,
            laborMinutesPerFixture: null,
            materialCostPer: null,
            recyclingCostPer: null,
            unitPrice: 650,
            wattsBefore: null,
            wattsAfter: null,
          },
        ],
      });
    }

    // Labor below loaded cost
    if (scheduleCount > 0) {
      const avgLabor = summary.labor / scheduleCount;
      const expectedPerFixture = (minsPerFixture / 60) * laborBilledRate;
      if (avgLabor < laborLoadedCost * 0.9 && avgLabor > 0) {
        suggestions.push({
          id: "labor-below-cost",
          category: "labor",
          headline: `Avg labor **${usd(avgLabor)}/fixture** — below loaded cost of **${usd(laborLoadedCost)}/fixture**`,
          detail: `At current rates you lose ${usd((laborLoadedCost - avgLabor) * scheduleCount)} on labor. Target: ~${usd(expectedPerFixture)}/fixture (${minsPerFixture} min × $${laborBilledRate}/hr).`,
          actionLabel: null,
          ops: null,
        });
      }
    }

    return {
      suggestions: suggestions.slice(0, 5),
      isHealthy: suggestions.length === 0,
      category,
    };
  }

  // ── TURNKEY ───────────────────────────────────────────────────────────────

  // 1. Material markup vs target
  //
  // `marginTargetPct` is a markup target despite its name (the column keeps
  // its historical name; see the schema). That is consistent with
  // everything below: the gap is priced off COST, and the remedy is to set
  // `materialMarkupPct` to the target — both only true of a markup.
  const targetPct =
    project.marginTargetPct != null ? num(project.marginTargetPct) : null;
  const actualMarkupPct = summary.markupPct ?? markupPct;
  if (
    targetPct !== null &&
    actualMarkupPct < targetPct - 0.005 &&
    summary.materialCost > 100
  ) {
    const gap = usd(summary.materialCost * (targetPct - actualMarkupPct));
    suggestions.push({
      id: "margin-below-target",
      category: "margin",
      headline: `Material markup **${pct(actualMarkupPct)}**, below your **${pct(targetPct)}** target (gap: ~${gap})`,
      detail: `Current markup ${pct(markupPct)} produces ${usd(summary.margin)} on materials. Increase materialMarkupPct to ${pct(targetPct)} in Settings to close the gap.`,
      actionLabel: null,
      ops: null,
    });
  }

  // 2. ComEd incentive — rate is zero but utility is ComEd
  const isComEdUtility = /comed|com\s*ed/i.test(project.utilityCompany ?? "");
  if (isComEdUtility && summary.wattsReduced > 0 && incentiveRate === 0) {
    const estimated = summary.wattsReduced * 0.8;
    suggestions.push({
      id: "incentive-rate-zero",
      category: "incentive",
      headline: `ComEd utility detected but incentive rate is $0/W — leaving ~**${usd(estimated)}** on the table`,
      detail: `Project reduces ${(summary.wattsReduced / 1000).toFixed(1)} kW. At $0.80/W DI&T rate that's ~${usd(estimated)}. Set incentive rate in Settings → Pricing.`,
      actionLabel: null,
      ops: null,
    });
  }

  // Made-in-IL bonus not configured
  if (isComEdUtility && summary.incentive > 0 && bonusRate === 0) {
    const estimated = summary.incentive * 0.1;
    suggestions.push({
      id: "bonus-rate-zero",
      category: "incentive",
      headline: `Made-in-IL bonus not set — missing ~**${usd(estimated)}** additional credit`,
      detail: `The IL-manufactured bonus is typically 10% of the ComEd incentive. Configure it in Settings → Pricing.`,
      actionLabel: null,
      ops: null,
    });
  }

  // 3. Payback competitiveness
  const payback = summary.simplePaybackYears;
  if (payback !== null && payback > 5) {
    const annualSavings = summary.billSavingsPerYear;
    const note =
      annualSavings < 100
        ? " No annual savings calculated — check wattage data."
        : ` Driven by ${usd(summary.net)} net investment vs ${usd(annualSavings)}/yr bill savings.`;
    suggestions.push({
      id: "competitive-payback",
      category: "competitive",
      headline: `Simple payback **${payback.toFixed(1)} yrs** — most customers target ≤ 5 yrs`,
      detail: note.trim(),
      actionLabel: null,
      ops: null,
    });
  }

  // 4. Labor avg below loaded cost
  if (scheduleCount > 0) {
    const avgLabor = summary.labor / scheduleCount;
    if (avgLabor > 0 && avgLabor < laborLoadedCost * 0.85) {
      suggestions.push({
        id: "labor-below-cost-tk",
        category: "labor",
        headline: `Avg billed labor **${usd(avgLabor)}/fixture** — may not cover loaded cost of **${usd(laborLoadedCost)}/fixture**`,
        detail: `If crew cost is ~$${laborLoadedCost}/fixture you're losing ${usd((laborLoadedCost - avgLabor) * scheduleCount)} on labor across ${scheduleCount} fixtures.`,
        actionLabel: null,
        ops: null,
      });
    }
  }

  // ── EXTERIOR lift check ───────────────────────────────────────────────────
  if (category === "turnkey-exterior") {
    const hasLift = equipmentItems.some((ei) =>
      /lift|boom|ladder/i.test(ei.description),
    );
    if (!hasLift && fixtureItems.length > 0) {
      suggestions.push({
        id: "equipment-lift-exterior",
        category: "equipment",
        headline:
          "No lift / boom rental — exterior job typically needs aerial access",
        detail:
          "Pole and canopy fixtures usually require a boom or scissor lift. Standard 5-day rental: $1,200–$1,800.",
        actionLabel: "Add boom lift rental ($1,400)",
        ops: [
          {
            type: "add_line",
            tempId: `new-lift-exterior`,
            kind: "equipment",
            description: "Boom Lift Rental (5 days)",
            ledRetrofit: null,
            qty: 1,
            laborCostPer: null,
            laborMinutesPerFixture: null,
            materialCostPer: null,
            recyclingCostPer: null,
            unitPrice: 1400,
            wattsBefore: null,
            wattsAfter: null,
          },
        ],
      });
    }
  }

  // ── INTERIOR high-bay lift check ─────────────────────────────────────────
  if (category === "turnkey-interior") {
    const hasHighBay = fixtureItems.some((fi) =>
      /high.?bay|warehouse|industrial/i.test(fi.description),
    );
    const hasLift = equipmentItems.some((ei) =>
      /lift|boom|scissor/i.test(ei.description),
    );
    if (hasHighBay && !hasLift) {
      suggestions.push({
        id: "equipment-lift-interior",
        category: "equipment",
        headline:
          "High-bay fixtures detected but no lift rental in the schedule",
        detail:
          "High-bay installs (>14 ft) typically need a scissor lift. Standard 5-day rental: $1,200–$1,500.",
        actionLabel: "Add scissor lift ($1,400)",
        ops: [
          {
            type: "add_line",
            tempId: `new-lift-interior`,
            kind: "equipment",
            description: "Scissor Lift Rental (5 days)",
            ledRetrofit: null,
            qty: 1,
            laborCostPer: null,
            laborMinutesPerFixture: null,
            materialCostPer: null,
            recyclingCostPer: null,
            unitPrice: 1400,
            wattsBefore: null,
            wattsAfter: null,
          },
        ],
      });
    }
  }

  // ── TENANT: after-hours note ──────────────────────────────────────────────
  if (category === "turnkey-tenant") {
    const hasAfterHoursLine = items.some(
      (i) =>
        i.kind === "equipment" &&
        /after.?hours|weekend|overtime/i.test(i.description),
    );
    const hasAfterHoursNote = /after.?hours|weekend/i.test(
      String(project.scope ?? "") + String(project.notes ?? ""),
    );
    if (!hasAfterHoursLine && !hasAfterHoursNote) {
      suggestions.push({
        id: "tenant-after-hours",
        category: "labor",
        headline:
          "Tenant fit-out — verify after-hours labor premium is included",
        detail:
          "Multi-tenant jobs typically require off-hours work. If not already in labor rates, consider a separate after-hours line or labor uplift.",
        actionLabel: null,
        ops: null,
      });
    }
  }

  /**
   * A non-fixture line that is the grid's material cost billed again.
   *
   * Only reachable on a turnkey quote — the labor-only branch returned
   * above, and `materialCost` is zero there anyway, so a materials line is
   * the only place material is charged and is not a duplicate.
   *
   * The rule and the wording come from `@/lib/duplicateMaterial`, the same
   * helper the form's insight list uses, so the two surfaces cannot end up
   * describing this differently.
   *
   * `unshift`, not `push`: the list is capped at 5, and "the customer may be
   * paying for the same materials twice" must not be dropped in favour of an
   * advisory note about after-hours labour.
   */
  const duplicateMaterial = findDuplicateMaterial(
    equipmentItems.map((i) => ({
      id: String(i.id),
      label: i.description,
      amount: num(i.unitPrice) * num(i.qty),
    })),
    summary.materialCost,
    fixtureItems.flatMap((i) => [i.ledRetrofit, i.description]),
  );
  for (const finding of duplicateMaterial) {
    suggestions.unshift({
      id: `duplicate-material-${finding.line.id}`,
      category: "anomaly",
      headline: DUPLICATE_MATERIAL_HEADLINE,
      detail: duplicateMaterialDetail(finding, usd),
      // Warning only. Nothing here may remove or re-price a line: a charge
      // that legitimately restates the material cost does happen, and the
      // estimator is the only one who knows which this is.
      actionLabel: null,
      ops: null,
    });
  }

  // Cap at 5 most relevant
  const ranked = suggestions.slice(0, 5);
  return {
    suggestions: ranked,
    isHealthy: ranked.length === 0,
    category,
  };
}
