/**
 * src/lib/quickQuoteProposal.ts
 *
 * Quick Quote step 2: turn a reviewed intake into the New Project form's own
 * sheet (`DraftPayload`), which `createProjectFromIntake` then turns into a
 * normal project + draft quote through the established path. Pure.
 *
 * The costing model stores, per fixture row:
 *   - material COST per fixture (+ markup %) — the sell price is computed by
 *     `computeQuote`, never stored here;
 *   - labor as MINUTES per fixture × the project's internal labor rate.
 *
 * So every amount is first reduced to an exact per-fixture dollar figure:
 *   per_fixture → as entered
 *   per_hour    → rate × hours (hours per fixture, or total hours ÷ qty)
 *   total       → amount ÷ qty
 * and converted to minutes only when the round trip reproduces the intended
 * line total to the cent. A total that does not divide evenly is kept whole as
 * a lump-sum item instead of being rounded — it is never multiplied by qty.
 */

import { computeQuote, effectivePricingSettings } from "@/lib/pricing";
import { defaultSheetColumns } from "@/lib/sheetColumns";
import { projectLineItems } from "@/lib/sheetModel";
import type {
  AdditionalCost,
  Cost,
  ProjectDetailKey,
  QQBudgetKey,
  QuickQuoteIntake,
  QuickQuoteLine,
} from "@/lib/quickQuote";
import {
  LINE_CHARGE_KEYS,
  LINE_CHARGE_LABEL,
  MISC_WORDS,
  PROJECT_DETAIL_KEYS,
  QQ_BUDGET_KEYS,
  RECYCLE_WORDS,
  appliesToLines,
  laborHoursValue,
  missingInfo,
  splitLocation,
} from "@/lib/quickQuote";
import { stripGeneratedNotes } from "@/lib/quickQuoteInstructions";
import type {
  DraftAdditionalItem,
  DraftGridRow,
  DraftPayload,
} from "@/services/db/draftService";

/** The New Project form's own default internal labor rate. */
export const FORM_DEFAULT_LABOR_RATE = 100;

const cents = (n: number) => Math.round(n * 100);
const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function lineName(l: QuickQuoteLine, i: number) {
  return l.product ?? l.existingFixture ?? `Line ${i + 1}`;
}

/** Labor for the whole line, in dollars, or null when it cannot be computed. */
export function lineLaborTotal(l: QuickQuoteLine): number | null {
  const { amount, unit } = l.labor;
  const qty = l.quantity ?? 0;
  if (amount === null) return null;
  if (unit === "per_fixture") return amount * qty;
  if (unit === "total") return amount;
  if (unit === "per_hour") {
    const hours = laborHoursValue(l.laborHours);
    const basis = l.laborHours?.basis;
    if (hours === null || !basis) return null;
    return basis === "per_fixture" ? amount * hours * qty : amount * hours;
  }
  return null;
}

/** Material cost for the whole line (before markup), or null. */
export function lineMaterialTotal(l: QuickQuoteLine): number | null {
  const { amount, unit } = l.material;
  if (amount === null) return null;
  if (unit === "per_fixture") return amount * (l.quantity ?? 0);
  if (unit === "total") return amount;
  return null;
}

/**
 * A line's misc / recycling / incentive charge as the sheet stores it: an
 * exact per-fixture figure. A line total is divided by quantity only when it
 * divides to the cent; otherwise `lump` carries the whole amount (charged
 * once, never rounded and never multiplied by quantity).
 */
export function lineChargePer(
  c: Cost | undefined,
  qty: number,
): { per: number; lump: number | null; total: number } {
  if (!c || c.amount === null || qty <= 0)
    return { per: 0, lump: null, total: 0 };
  if (c.unit === "per_fixture")
    return {
      per: c.amount,
      lump: null,
      total: Math.round(c.amount * qty * 100) / 100,
    };
  if (c.unit === "total") {
    return cents(c.amount) % qty === 0
      ? { per: cents(c.amount) / qty / 100, lump: null, total: c.amount }
      : { per: 0, lump: c.amount, total: c.amount };
  }
  return { per: 0, lump: null, total: 0 };
}

/** The fixtures a cost is charged on, and its total — null while unresolved. */
export function additionalCostTotal(
  c: AdditionalCost,
  lines: QuickQuoteLine[],
): { quantity: number | null; total: number | null } {
  if (c.amount === null || c.basis === null)
    return { quantity: null, total: null };
  if (c.basis === "lump_sum") return { quantity: null, total: c.amount };
  const covered = appliesToLines(c, lines);
  if (!covered) return { quantity: null, total: null };
  const qty = covered.reduce((n, l) => n + (l.quantity ?? 0), 0);
  return { quantity: qty, total: Math.round(c.amount * qty * 100) / 100 };
}

/**
 * How a charge is described in notes: its basis exactly as resolved. An
 * unknown basis is never called "per fixture"; its amount is kept and marked
 * as not included until confirmed.
 */
export function additionalCostLabel(
  c: AdditionalCost,
  lines: QuickQuoteLine[],
): string {
  if (c.amount === null)
    return `${c.description}: amount needs confirmation — not included`;
  const { quantity, total } = additionalCostTotal(c, lines);
  if (c.basis === "lump_sum")
    return `${c.description}: ${money(c.amount)} lump sum, charged once`;
  if (c.basis === "per_fixture")
    return total !== null
      ? `${c.description}: ${money(c.amount)} per fixture × ${quantity} fixtures = ${money(total)}`
      : `${c.description}: ${money(c.amount)} per fixture — which fixtures it covers needs confirmation; not included`;
  return `${c.description}: ${money(c.amount)} — basis needs confirmation; not included in the total until confirmed`;
}

/** Charges whose amount or basis is unresolved, so the total excludes them. */
export function unresolvedCharges(intake: QuickQuoteIntake): AdditionalCost[] {
  return (intake.additionalCosts ?? []).filter(
    (c) => additionalCostTotal(c, intake.lines).total === null,
  );
}

export function additionalCostsTotal(intake: QuickQuoteIntake): number {
  return (intake.additionalCosts ?? []).reduce(
    (n, c) => n + (additionalCostTotal(c, intake.lines).total ?? 0),
    0,
  );
}

/**
 * Everything that must be resolved before a proposal can be generated, in
 * plain language. Empty = ready. This is THE completeness check: the draft
 * status, the "Still needed" list and the Generate button all use it.
 * Optional details (wattage, contact, budgets, …) never block.
 */
export function proposalBlockers(intake: QuickQuoteIntake): string[] {
  const out = [...missingInfo(intake)];
  if (intake.sourceQuote?.status === "pending_selection") {
    out.push(
      `Prior quote ${intake.sourceQuote.ref}: preview and select a source quote, or continue from scratch`,
    );
  }
  for (const q of intake.questions) out.push(`Open question: ${q.question}`);
  const turnkey = intake.scope.value !== "labor_only";
  intake.lines.forEach((l, i) => {
    const name = lineName(l, i);
    if (l.quantity !== null && l.quantity <= 0)
      out.push(`${name}: quantity must be at least 1`);
    if (turnkey && l.material.unit === "per_hour") {
      out.push(
        `${name}: material cost can't be per hour — enter it per fixture or as a total`,
      );
    }
    if (
      turnkey &&
      l.material.unit === "total" &&
      l.material.amount !== null &&
      l.quantity
    ) {
      if (cents(l.material.amount) % l.quantity !== 0) {
        out.push(
          `${name}: a material total of ${money(l.material.amount)} doesn't divide evenly across ${l.quantity} fixtures — enter the cost per fixture instead`,
        );
      }
    }
    if (l.labor.unit === "per_hour" && l.labor.amount !== null) {
      if (laborHoursValue(l.laborHours) === null || !l.laborHours?.basis) {
        out.push(
          `${name}: labor is ${money(l.labor.amount)} per hour, but no labor time was given — enter hours or minutes per fixture, or for the whole line, so the labor total can be calculated`,
        );
      }
    }
    for (const k of LINE_CHARGE_KEYS) {
      const c = l[k];
      if (!c || c.amount === null) continue;
      const label = c.label ?? LINE_CHARGE_LABEL[k];
      if (c.unit === "per_hour")
        out.push(
          `${name}: ${label} can't be per hour — enter it per fixture or as a line total`,
        );
      else if (!c.unit || c.unit === "unknown")
        out.push(`${name}: ${label} — per fixture or a line total?`);
      else if (
        k === "incentive" &&
        c.unit === "total" &&
        l.quantity &&
        cents(c.amount) % l.quantity !== 0
      )
        out.push(
          `${name}: an incentive total of ${money(c.amount)} doesn't divide evenly across ${l.quantity} fixtures — enter it per fixture, or as the project incentive amount`,
        );
    }
  });
  if (
    intake.pricing?.additionalCosts === "none" &&
    (intake.additionalCosts ?? []).length > 0
  ) {
    out.push(
      "You said there are no additional costs, but some are listed — remove them or correct the instruction",
    );
  }
  if (turnkey && (intake.pricing?.markupPct ?? null) === null) {
    out.push("Material markup — confirm the markup to apply (0% is allowed)");
  }
  return Array.from(new Set(out));
}

/** True when a proposal can be generated. */
export function quickQuoteReady(intake: QuickQuoteIntake): boolean {
  return proposalBlockers(intake).length === 0;
}

export type SheetBuild = {
  sheet: DraftPayload;
  laborRate: number;
  /** Plain-language notes on how amounts were carried over. */
  notes: string[];
  /** Expected totals, for display and verification (all at cost). */
  materialCostTotal: number;
  laborTotal: number;
  /** Line misc charges (including a combined misc./recycling charge). */
  miscTotal: number;
  recyclingTotal: number;
  /** Equipment / dumpster / sample / project misc budgets. */
  budgetsTotal: number;
  /** Additional costs (per-fixture × fixtures, plus lump sums), at cost. */
  additionalCostTotal: number;
  /**
   * What was asked for vs what the generated quote provides. Every quote has
   * a one-page Proposal Summary; the full quote document is not limited to
   * one page, so a one-page request is never reported as a one-page quote.
   */
  format: {
    requested: "one_page" | null;
    delivered: "standard_with_one_page_summary";
  };
};

export type SheetContext = {
  /** The signed-in user — used only when the request didn't name an estimator. */
  estimatorName: string;
  estimatorEmail: string;
  /** Marker stored in the snapshot so a retry can find a half-created project. */
  quickQuoteRef: string;
  request: string;
};

/**
 * Project details for the sheet: what the review holds, then the parts of
 * the location as written (older drafts kept only `location`). Never copies
 * the whole location into both address and city.
 */
export function projectDetails(
  intake: QuickQuoteIntake,
): Partial<Record<ProjectDetailKey, string>> {
  const out: Partial<Record<ProjectDetailKey, string>> = {};
  const fromLoc = splitLocation(intake.location.value);
  for (const [k, v] of Object.entries(fromLoc)) {
    if (v) out[k as ProjectDetailKey] = v;
  }
  for (const k of PROJECT_DETAIL_KEYS) {
    const f = intake.project?.[k];
    if (f?.value) out[k] = f.value.trim();
    // A field cleared in review stays cleared.
    else if (f?.edited) delete out[k];
  }
  return out;
}

function isRecyclingOnly(desc: string) {
  return RECYCLE_WORDS.test(desc) && !MISC_WORDS.test(desc);
}

/**
 * Builds the sheet. By default call only when `proposalBlockers` is empty.
 *
 * `incomplete: true` is the Lumen draft mode: business gaps never block an
 * internal draft. The same generator runs, but an unknown quantity or amount
 * contributes nothing (the sheet needs a number, so 0 is stored) and the
 * caller MUST record each such cell as an open "missing" issue
 * (`@/lib/draftIntake`) — that issue, not the 0, is the authoritative value.
 * No rows are fabricated: an intake with no lines yields an empty sheet.
 */
/**
 * The hourly rate the rows themselves imply, when every row that states both
 * labor minutes (or hours) per fixture and labor dollars per fixture agrees
 * on one rate to the cent. Lets the sheet keep the stated minutes as the real
 * installation time instead of deriving minutes from a default rate.
 */
export function impliedLaborRate(lines: QuickQuoteLine[]): number | null {
  const pairs = lines
    .filter(
      (l) =>
        l.labor.unit === "per_fixture" &&
        l.labor.amount !== null &&
        l.laborHours?.basis === "per_fixture" &&
        (laborHoursValue(l.laborHours) ?? 0) > 0,
    )
    .map((l) => ({
      dollars: l.labor.amount as number,
      hours: laborHoursValue(l.laborHours) as number,
    }));
  if (pairs.length === 0) return null;
  const rate = Math.round((pairs[0].dollars / pairs[0].hours) * 100) / 100;
  if (rate <= 0) return null;
  const agree = pairs.every(
    (p) => Math.abs(p.hours * rate - p.dollars) <= 0.01,
  );
  return agree ? rate : null;
}

/**
 * Pricing a complete total needs but the intake leaves open: an unknown
 * quantity, or a material/labor amount or basis nobody has confirmed. The
 * sheet carries a 0 placeholder for these — never a confirmed zero.
 */
export function unresolvedLinePricing(intake: QuickQuoteIntake): string[] {
  const turnkey = intake.scope.value !== "labor_only";
  const known = (c: { amount: number | null; unit: string | null }) =>
    c.amount !== null && c.unit !== null && c.unit !== "unknown";
  const out: string[] = [];
  intake.lines.forEach((l, i) => {
    const name = lineName(l, i);
    if (l.quantity === null) out.push(`${name}: quantity`);
    if (turnkey && !known(l.material)) out.push(`${name}: material cost`);
    const laborOk =
      known(l.labor) &&
      (l.labor.unit !== "per_hour" ||
        (laborHoursValue(l.laborHours) !== null && !!l.laborHours?.basis));
    if (!laborOk) out.push(`${name}: labor`);
    if (!l.misc && (l.evidence?.misc?.candidates || l.evidence?.misc?.missing))
      out.push(`${name}: miscellaneous allowance`);
  });
  // Pricing instructions the total can't honor yet (e.g. a requested labor
  // markup): the calculated figure is provisional, never complete.
  for (const q of intake.questions) if (q.affectsPrice) out.push(q.question);
  return out;
}

export function buildProposalSheet(
  intake: QuickQuoteIntake,
  ctx: SheetContext,
  opts: { incomplete?: boolean } = {},
): SheetBuild {
  if (!opts.incomplete) {
    const blockers = proposalBlockers(intake);
    if (blockers.length) throw new Error(`Not ready: ${blockers[0]}`);
  }
  const labor = intake.scope.value === "labor_only";
  const markupPct = labor ? 0 : (intake.pricing?.markupPct ?? 0);
  const rates = intake.pricing?.rates ?? {};

  // Internal labor rate: the one the user stated; else the stated hourly rate
  // when every hourly line agrees (so the form shows real hours); else the
  // form's own default — used only as the minutes↔dollars carrier, labor
  // dollars are unchanged.
  const hourly = Array.from(
    new Set(
      intake.lines
        .filter((l) => l.labor.unit === "per_hour" && l.labor.amount)
        .map((l) => l.labor.amount as number),
    ),
  );
  const statedRate = rates.internalLaborRate?.value ?? null;
  const implied = impliedLaborRate(intake.lines);
  const laborRate =
    statedRate !== null && statedRate > 0
      ? statedRate
      : hourly.length === 1
        ? hourly[0]
        : (implied ?? FORM_DEFAULT_LABOR_RATE);

  const notes: string[] = [];
  if (
    laborRate === implied &&
    implied !== null &&
    !(statedRate !== null && statedRate > 0) &&
    hourly.length !== 1
  )
    notes.push(
      `Internal labor rate ${money(implied)}/hr: every row's stated labor minutes and labor per fixture agree at this rate, so both are kept exactly as given.`,
    );
  const rows: DraftGridRow[] = [];
  const additionalItems: DraftAdditionalItem[] = [];
  let materialCostTotal = 0;
  let laborTotal = 0;
  let miscTotal = 0;
  let recyclingTotal = 0;
  let incentiveAny = false;
  let carrierUsed = false;

  intake.lines.forEach((l, i) => {
    const qty =
      l.quantity !== null && l.quantity > 0
        ? l.quantity
        : opts.incomplete
          ? 0
          : (l.quantity as number);
    const name = lineName(l, i);
    const matTotal = labor ? 0 : (lineMaterialTotal(l) ?? 0);
    const labTotal = lineLaborTotal(l) ?? 0;
    materialCostTotal += matTotal;
    laborTotal += labTotal;
    const rowNotes: string[] = [];
    if (l.notes?.trim()) rowNotes.push(l.notes.trim());

    // Quantity unknown (incomplete drafts only): a per-fixture amount is still
    // a per-fixture amount; a total can't be spread and stays an open issue.
    const materialPer =
      qty > 0
        ? cents(matTotal) / qty / 100
        : !labor && l.material.unit === "per_fixture"
          ? (l.material.amount ?? 0)
          : 0;
    const laborPerUnknownQty =
      qty > 0
        ? null
        : l.labor.unit === "per_fixture"
          ? l.labor.amount
          : l.labor.unit === "per_hour" &&
              l.laborHours?.basis === "per_fixture" &&
              l.labor.amount !== null
            ? l.labor.amount * (laborHoursValue(l.laborHours) ?? 0)
            : null;

    // Installation time stated per fixture, priced at the sheet's own rate
    // (or with no rate yet): the stated minutes ARE the sheet value — never
    // dollars converted back to minutes. Explicit 0 stays 0.
    const statedTimeH = laborHoursValue(l.laborHours);
    const timeAtSheetRate =
      statedTimeH !== null &&
      l.laborHours?.basis === "per_fixture" &&
      (l.labor.amount === null ||
        (l.labor.unit === "per_hour" && l.labor.amount === laborRate));
    let laborMinutes = 0;
    if (timeAtSheetRate) {
      laborMinutes =
        l.laborHours?.unit === "minutes"
          ? (l.laborHours.value as number)
          : (statedTimeH as number) * 60;
    } else if (laborPerUnknownQty !== null && laborPerUnknownQty > 0) {
      laborMinutes =
        Math.round((laborPerUnknownQty / laborRate) * 60 * 10000) / 10000;
    } else if (labTotal > 0 && qty > 0) {
      const per = labTotal / qty;
      const minutes = Math.round((per / laborRate) * 60 * 10000) / 10000;
      const roundTrip = (minutes / 60) * laborRate * qty;
      if (Math.abs(roundTrip - labTotal) < 0.005) {
        laborMinutes = minutes;
      } else {
        additionalItems.push({
          id: `qq-labor-${i}`,
          label: `Labor — ${name} (lump sum)`,
          amount: Math.round(labTotal * 100) / 100,
          notes: "From Quick Quote: total labor for this line, not per fixture",
        });
        notes.push(
          `${name}: labor total ${money(labTotal)} doesn't divide evenly per fixture, so it was added once as a lump-sum item.`,
        );
      }
    }
    // Supplied minutes that agree with the labor dollars at this rate (within
    // a cent per fixture) are the real installation time: kept as stated.
    const statedH = laborHoursValue(l.laborHours);
    const statedPerFixtureMin =
      statedH !== null && l.laborHours?.basis === "per_fixture"
        ? statedH * 60
        : null;
    const statedAgrees =
      l.labor.unit === "per_fixture" &&
      statedPerFixtureMin !== null &&
      l.labor.amount !== null &&
      Math.abs((statedPerFixtureMin / 60) * laborRate - l.labor.amount) <= 0.01;
    if (statedAgrees && statedPerFixtureMin !== null && laborMinutes > 0) {
      laborMinutes = statedPerFixtureMin;
      rowNotes.push(
        `Labor ${money(l.labor.amount as number)} per fixture = ${l.laborHours?.value} ${l.laborHours?.unit === "minutes" ? "minutes" : "hours"} at ${money(laborRate)}/hr (stated time and amount agree; counted once)`,
      );
    } else if (l.labor.unit === "per_fixture" || l.labor.unit === "total") {
      // Minutes here only carry a dollar amount; they are not install time.
      if (laborMinutes > 0) {
        carrierUsed = true;
        rowNotes.push(
          `Labor entered as ${money(l.labor.amount as number)} ${l.labor.unit === "total" ? "for the line" : "per fixture"}; labor minutes are derived from the ${money(laborRate)}/hr internal rate to carry that amount, not a measured installation time`,
        );
      }
      const h = laborHoursValue(l.laborHours);
      if (h !== null && l.laborHours?.basis)
        rowNotes.push(
          `Stated installation time: ${l.laborHours.value} ${l.laborHours.unit === "minutes" ? "minutes" : "hours"} ${l.laborHours.basis === "per_fixture" ? "per fixture" : "for the line"}`,
        );
    }
    if (l.labor.unit === "total") {
      notes.push(
        `${name}: labor ${money(l.labor.amount as number)} is a total for the line — not multiplied by quantity.`,
      );
    }
    if (l.labor.unit === "per_hour" && l.laborHours?.value) {
      notes.push(
        `${name}: labor ${money(l.labor.amount as number)}/hr × ${l.laborHours.value} ${l.laborHours.unit === "minutes" ? "minutes" : "hours"} ${l.laborHours.basis === "per_fixture" ? "per fixture" : "total"} = ${money(labTotal)}.`,
      );
    }

    // Line charges: their own sheet fields (miscCost / recyclingCost /
    // incentivePerFixture), never a product row, never marked up.
    const misc = lineChargePer(l.misc, qty);
    const rec = lineChargePer(l.recycling, qty);
    const inc = lineChargePer(l.incentive, qty);
    let miscPer = misc.per;
    let recyclingPer = rec.per;
    if (l.incentive?.amount != null) incentiveAny = true;
    for (const [key, r] of [
      ["misc", misc],
      ["recycling", rec],
    ] as const) {
      const c = l[key];
      if (!c || c.amount === null) continue;
      const label = c.label ?? LINE_CHARGE_LABEL[key];
      if (r.lump !== null) {
        additionalItems.push({
          id: `qq-${key}-${l.id}`,
          label: `${label} — ${name}`,
          amount: r.lump,
          notes: `From Quick Quote: ${money(r.lump)} for the line; doesn't divide evenly across ${qty} fixtures, so it is charged once`,
        });
        notes.push(
          `${name}: ${label} ${money(r.lump)} for the line doesn't divide evenly across ${qty} fixtures, so it was added once as a lump-sum item (not rounded).`,
        );
      }
      const includesRecycling =
        key === "misc" && RECYCLE_WORDS.test(label) && MISC_WORDS.test(label);
      rowNotes.push(
        `${label}: ${c.unit === "total" ? `${money(c.amount)} for the line` : `${money(c.amount)}/fixture`}${includesRecycling ? " (one combined charge — recycling is included here and not charged again)" : ""}`,
      );
      if (includesRecycling)
        notes.push(
          `${name}: “${label}” is one combined charge of ${money(c.amount)}${c.unit === "total" ? "" : " per fixture"} in Misc; recycling is included and not charged separately.`,
        );
    }

    // Older drafts: per-fixture additional costs not yet on the line.
    for (const c of intake.additionalCosts ?? []) {
      if (c.basis !== "per_fixture" || c.amount === null) continue;
      if (!appliesToLines(c, intake.lines)?.some((x) => x.id === l.id))
        continue;
      if (isRecyclingOnly(c.description)) recyclingPer += c.amount;
      else miscPer += c.amount;
      rowNotes.push(`Includes ${c.description} ${money(c.amount)}/fixture`);
    }
    miscTotal += (miscPer - misc.per) * qty + misc.total;
    recyclingTotal += (recyclingPer - rec.per) * qty + rec.total;

    const prov = provenanceNote(l);
    if (prov) rowNotes.push(prov);

    rows.push({
      id: `qq-row-${i}`,
      // Costing sheet convention: Description = what is there now,
      // LED Retrofit = what replaces it. Older drafts have no existing
      // fixture and keep the product in Description, as before.
      description: l.existingFixture ? l.existingFixture : name,
      ledRetrofit: l.existingFixture ? (l.product ?? "") : "",
      qty,
      // Unknown stays unknown (null), an explicit 0 stays 0.
      wattsBefore: l.wattsBefore?.value ?? null,
      wattsAfter: l.wattsAfter?.value ?? null,
      laborMinutes,
      materialCost: materialPer,
      markupPct: labor ? 0 : (l.markupPct?.value ?? markupPct),
      miscCost: Math.round(miscPer * 1e6) / 1e6,
      recyclingCost: Math.round(recyclingPer * 1e6) / 1e6,
      incentivePerFixture: inc.per,
      customFields: {},
      notes: rowNotes.join("; "),
    });
  });
  if (carrierUsed)
    notes.push(
      `Labor entered in dollars is kept exactly; the sheet stores it as minutes at the ${money(laborRate)}/hr internal labor rate${statedRate !== null ? " you gave" : hourly.length === 1 ? " (your hourly rate)" : " (the New Project form's default)"}. Those minutes are not a measured installation time.`,
    );

  // Lump-sum additional costs: one additional item each, charged once.
  let additionalTotal = 0;
  for (const c of intake.additionalCosts ?? []) {
    const { quantity, total } = additionalCostTotal(c, intake.lines);
    if (total === null) {
      notes.push(`${additionalCostLabel(c, intake.lines)}.`);
      continue;
    }
    additionalTotal += total;
    if (c.basis === "lump_sum") {
      additionalItems.push({
        id: `qq-extra-${c.id}`,
        label: c.description,
        amount: total,
        notes: "From Quick Quote: lump-sum additional cost",
      });
      notes.push(`${c.description}: ${money(total)} lump sum, charged once.`);
    } else {
      notes.push(
        `${c.description}: ${money(c.amount as number)} per fixture × ${quantity} fixtures = ${money(total)}.`,
      );
    }
  }
  if ((intake.additionalCosts ?? []).length > 0) {
    notes.push(
      "Additional costs are added at cost: material markup does not apply to them; sales tax, when entered, applies to the whole proposal including them.",
    );
  }

  const budget = (k: QQBudgetKey) => intake.budgets?.[k];
  const budgetAmount = (k: QQBudgetKey) => budget(k)?.amount ?? 0;
  const budgetsTotal = QQ_BUDGET_KEYS.reduce((n, k) => n + budgetAmount(k), 0);

  const details = projectDetails(intake);
  const p = intake.pricing;
  const incentiveAmount = rates.incentiveAmount?.value ?? null;
  const incentivePerWatt = rates.incentivePerWatt?.value ?? null;
  const incentivesEnabled =
    p?.incentives === "none"
      ? false
      : (p?.incentivesEnabled ??
        (incentiveAmount !== null ||
          incentiveAny ||
          (incentivePerWatt !== null && incentivePerWatt > 0)));

  const noteParts = [
    `Quick Quote request:\n${stripGeneratedNotes(ctx.request)}`,
  ];
  if (intake.location.value)
    noteParts.push(
      `Location as given: ${intake.location.value}${details.siteName ? `\nSite: ${details.siteName}` : ""}`,
    );
  else if (details.siteName) noteParts.push(`Site: ${details.siteName}`);
  if (intake.proposalFormat === "one_page")
    noteParts.push(
      "Requested format: a one-page proposal. Use the quote's one-page Proposal Summary; the full quote document is not limited to one page.",
    );
  if ((intake.additionalCosts ?? []).length > 0)
    noteParts.push(
      `Additional costs:\n${(intake.additionalCosts ?? [])
        .map((c) => {
          return `- ${additionalCostLabel(c, intake.lines)}`;
        })
        .join("\n")}`,
    );
  const src = intake.sourceQuote;
  if (src?.status === "applied") {
    noteParts.push(
      `Based on previous quote ${src.quoteNumber} (${src.projectName}, ${src.dateLabel} ${src.date.slice(0, 10)}). ` +
        (src.pricesConfirmed
          ? "Historical prices from that quote were confirmed by the estimator; lines using them say so."
          : "Historical prices were not used."),
    );
  }
  if (intake.requirements.length)
    noteParts.push(
      `Requirements:\n${intake.requirements.map((r) => `- ${r}`).join("\n")}`,
    );
  if (intake.exclusions.length)
    noteParts.push(
      `Exclusions:\n${intake.exclusions.map((r) => `- ${r}`).join("\n")}`,
    );
  if (intake.generalNotes?.length)
    noteParts.push(
      `Notes:\n${intake.generalNotes.map((r) => `- ${r}`).join("\n")}`,
    );

  const estimatorName = details.estimatorName ?? ctx.estimatorName;
  const estimatorEmail = details.estimatorEmail ?? ctx.estimatorEmail;
  if (!details.estimatorName && ctx.estimatorName)
    notes.push(
      `Estimator: ${ctx.estimatorName} (you, the signed-in user — not named in the request).`,
    );
  if (p?.markupSource === "default" && !labor)
    notes.push(
      `Material markup ${markupPct}% is your workspace default, shown in review.`,
    );
  if (statedRate === null && hourly.length !== 1 && laborTotal > 0)
    notes.push(
      `Internal labor rate: the New Project form's default ${money(FORM_DEFAULT_LABOR_RATE)}/hr, used only to store labor dollars as minutes.`,
    );
  // Unconfirmed tax is left off the total — never described as tax-exempt.
  const taxNote =
    p?.taxSource === "user" && p.salesTaxPct !== null
      ? p.salesTaxPct === 0
        ? "Sales tax: none, as you stated."
        : `Sales tax: ${p.salesTaxPct}%, as you stated.`
      : "Sales tax: not yet confirmed. It is not included in this draft's total and this is not a tax exemption — enter the rate once it's confirmed.";
  notes.push(taxNote);
  noteParts.push(taxNote);
  if (intake.proposalFormat === "one_page")
    notes.push(
      "You asked for a one-page proposal: the quote's one-page Proposal Summary is available; the full quote document is not limited to one page.",
    );

  const sheet: DraftPayload & { quickQuoteRef: string } = {
    projectName: intake.projectName.value ?? "",
    customer: intake.customer.value ?? "",
    estimatorName,
    estimatorEmail,
    address: details.address ?? "",
    buildingUnit: details.buildingUnit ?? "",
    city: details.city ?? "",
    state: details.state ?? "",
    postalCode: details.postalCode ?? "",
    country: details.country ?? "",
    contactPerson: details.contactPerson ?? "",
    contactEmail: details.contactEmail ?? "",
    buildingType: details.buildingType ?? "",
    utilityCompany: details.utilityCompany ?? "",
    scope:
      details.scopeSummary ??
      (labor
        ? "Labor-only installation"
        : "Turnkey (material and installation)"),
    internalLaborRate: laborRate,
    materialMode: labor ? "labor_only" : "material_supply",
    incentivesEnabled,
    incentiveAmount: incentiveAmount ?? 0,
    incentiveProgramName: p?.incentiveProgramName?.value ?? "",
    // Null = "use the workspace default"; never an inferred 0.
    energyRatePerKwh: rates.energyRatePerKwh?.value ?? null,
    annualOperatingHours: rates.annualOperatingHours?.value ?? null,
    incentivePerWatt,
    salesTaxPct: p?.salesTaxPct ?? null,
    equipmentBudget: budgetAmount("equipment"),
    equipmentBudgetNotes: budget("equipment")?.notes ?? "",
    dumpsterBudget: budgetAmount("dumpster"),
    dumpsterBudgetNotes: budget("dumpster")?.notes ?? "",
    sampleBudget: budgetAmount("sample"),
    sampleBudgetNotes: budget("sample")?.notes ?? "",
    miscCostsBudget: budgetAmount("misc"),
    miscCostsNotes: budget("misc")?.notes ?? "",
    additionalItems,
    note: noteParts.join("\n\n"),
    columns: defaultSheetColumns(),
    rows,
    attachedFiles: [],
    quickQuoteRef: ctx.quickQuoteRef,
  };
  return {
    sheet,
    laborRate,
    notes,
    materialCostTotal,
    laborTotal,
    miscTotal: Math.round(miscTotal * 100) / 100,
    recyclingTotal: Math.round(recyclingTotal * 100) / 100,
    budgetsTotal: Math.round(budgetsTotal * 100) / 100,
    additionalCostTotal: Math.round(additionalTotal * 100) / 100,
    format: {
      requested: intake.proposalFormat === "one_page" ? "one_page" : null,
      delivered: "standard_with_one_page_summary",
    },
  };
}

/**
 * The arguments `createProjectFromIntake` needs, taken from the built sheet
 * — every reviewed value, nothing hardcoded blank.
 */
export function intakeArgsFromSheet(s: DraftPayload) {
  const orNull = (v: string) => (v.trim() ? v.trim() : null);
  const money0 = (n: number) => (n > 0 ? n : null);
  return {
    name: s.projectName || null,
    customer: s.customer,
    address: s.address,
    buildingUnit: orNull(s.buildingUnit),
    city: s.city,
    state: s.state,
    postalCode: orNull(s.postalCode),
    country: orNull(s.country),
    estimatorName: s.estimatorName || null,
    estimatorEmail: s.estimatorEmail || null,
    notes: s.note,
    contactPerson: orNull(s.contactPerson),
    contactEmail: orNull(s.contactEmail),
    buildingType: orNull(s.buildingType),
    utilityCompany: orNull(s.utilityCompany),
    scope: s.scope,
    internalLaborRate: s.internalLaborRate,
    materialSupplyMode: s.materialMode,
    incentivesEnabled: s.incentivesEnabled,
    incentiveAmount: s.incentivesEnabled ? s.incentiveAmount : null,
    incentiveProgramName: s.incentivesEnabled
      ? orNull(s.incentiveProgramName)
      : null,
    equipmentBudget: money0(s.equipmentBudget),
    equipmentBudgetNotes: orNull(s.equipmentBudgetNotes),
    dumpsterBudget: money0(s.dumpsterBudget),
    dumpsterBudgetNotes: orNull(s.dumpsterBudgetNotes),
    sampleBudget: money0(s.sampleBudget),
    sampleBudgetNotes: orNull(s.sampleBudgetNotes),
    miscCostsBudget: money0(s.miscCostsBudget),
    miscCostsNotes: orNull(s.miscCostsNotes),
    additionalItems: s.additionalItems,
  };
}

export type QuickQuotePriceSummary = {
  fixtures: number;
  materialCost: number;
  labor: number;
  /** Line misc (incl. a combined misc./recycling charge), at cost. */
  misc: number;
  recycling: number;
  /** Budgets, additional items and lump sums (the quote's equipment lines). */
  projectCharges: number;
  /** Additional costs only (kept for the per-cost breakdown). */
  additionalCosts: number;
  /** Everything at cost, before markup, incentives and tax. */
  baseCost: number;
  /** From the standard pricing engine, on the same sheet the proposal gets. */
  materialSell: number;
  incentives: number;
  salesTax: number;
  /** Selling price: base cost + markup − incentives + tax. */
  total: number;
  markupPct: number;
  /** False while markup is only the disclosed workspace default, or tax unanswered. */
  confirmed: boolean;
  /**
   * Charges left out of `total` because their amount or basis is unresolved.
   * While any exist the total is not complete and must not be shown as such.
   */
  unresolvedCharges: { description: string; amount: number | null }[];
  /** Line quantities and material/labor pricing still unresolved. */
  unresolvedPricing: string[];
  complete: boolean;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Base costs and the selling price, both from the sheet the proposal will be
 * created from, priced by `computeQuote` — the engine every quote uses.
 */
export function quickQuotePriceSummary(
  intake: QuickQuoteIntake,
  build: SheetBuild,
): QuickQuotePriceSummary {
  const items = projectLineItems(build.sheet);
  const labor = intake.scope.value === "labor_only";
  // The sheet carries the job's own rates; a rate nobody gave stays at the
  // workspace default on the quote and contributes nothing in this preview.
  const q = computeQuote(
    items,
    effectivePricingSettings(
      {
        materialMarkupPct: 0,
        depositPct: 0,
        incentivePerWatt: 0,
        energyRatePerKwh: 0,
        annualOperatingHours: 0,
        madeInIllinoisBonusPct: 0,
      },
      {
        salesTaxPct: build.sheet.salesTaxPct,
        incentivePerWatt: build.sheet.incentivePerWatt,
        energyRatePerKwh: build.sheet.energyRatePerKwh,
        annualOperatingHours: build.sheet.annualOperatingHours,
      },
    ),
    labor ? "labor" : "turnkey",
  );
  const p = intake.pricing;
  const confirmed =
    (labor || p?.markupSource === "user") && p?.taxSource === "user";
  const base = q.materialCost + q.labor + q.misc + q.recycling + q.equipment;
  const unresolved = unresolvedCharges(intake);
  const openPricing = unresolvedLinePricing(intake);
  return {
    fixtures: intake.lines.reduce((n, l) => n + (l.quantity ?? 0), 0),
    materialCost: build.materialCostTotal,
    labor: build.laborTotal,
    misc: r2(q.misc),
    recycling: r2(q.recycling),
    projectCharges: r2(q.equipment),
    additionalCosts: build.additionalCostTotal,
    baseCost: r2(base),
    materialSell: q.materials,
    incentives: r2(q.incentive),
    salesTax: q.salesTax,
    total: r2(q.net),
    markupPct: labor ? 0 : (p?.markupPct ?? 0),
    confirmed: Boolean(confirmed),
    unresolvedCharges: unresolved.map((c) => ({
      description: c.description,
      amount: c.amount,
    })),
    unresolvedPricing: openPricing,
    complete:
      Boolean(confirmed) && unresolved.length === 0 && openPricing.length === 0,
  };
}

/** Per-line note recording which values came from a previous quote. */
export function provenanceNote(l: QuickQuoteLine): string {
  const parts: string[] = [];
  if (l.basedOn) {
    parts.push(
      `Based on ${l.basedOn.quoteNumber}${l.basedOn.lineDescription ? ` line “${l.basedOn.lineDescription}”` : ""}`,
    );
  }
  for (const [label, c] of [
    ["material cost", l.material],
    ["labor", l.labor],
  ] as const) {
    if (c.source === "previous_quote" && c.origin && c.amount !== null) {
      parts.push(
        `${label} $${c.amount.toFixed(2)}/fixture is a historical price from ${c.origin.quoteNumber} (${c.origin.dateLabel} ${c.origin.date.slice(0, 10)})`,
      );
    }
  }
  return parts.join("; ");
}

/** Requirements and exclusions, verbatim, appended to any scope narrative. */
export function requirementsBlock(intake: QuickQuoteIntake): string {
  const parts: string[] = [];
  if (intake.requirements.length)
    parts.push(
      `Requirements:\n${intake.requirements.map((r) => `• ${r}`).join("\n")}`,
    );
  if (intake.exclusions.length)
    parts.push(
      `Exclusions:\n${intake.exclusions.map((r) => `• ${r}`).join("\n")}`,
    );
  return parts.join("\n\n");
}

const UNSUPPORTED_CLAIMS =
  /\b(warrant\w*|guarantee\w*|certif\w*|UL[- ]?listed|DLC|Energy Star|deliver\w*|lead[- ]time|ship\w*|lumens?|kelvin|CCT|CRI|IP\d\d|rebates?|incentives?|savings?)\b/gi;

/**
 * Checks AI scope wording against the reviewed facts. Returns the problems;
 * empty = acceptable. Rejects unsupported claims and any number not present
 * in the facts.
 */
export function validateScopeWording(text: string, facts: string): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (t.length < 40) problems.push("too short");
  if (t.length > 1500) problems.push("too long");
  const lowerFacts = facts.toLowerCase();
  for (const m of t.matchAll(UNSUPPORTED_CLAIMS)) {
    if (!lowerFacts.includes(m[0].toLowerCase()))
      problems.push(`unsupported claim: ${m[0]}`);
  }
  const factNums = new Set(
    (facts.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n))),
  );
  for (const n of t.replace(/,(?=\d{3})/g, "").match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!factNums.has(String(Number(n))))
      problems.push(`number not in the facts: ${n}`);
  }
  return Array.from(new Set(problems));
}
