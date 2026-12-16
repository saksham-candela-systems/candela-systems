/**
 * src/lib/sheetInsights.ts
 *
 * What is missing from a costing sheet, before anybody asks.
 *
 * The quote's chat opens with `quoteAnalyzer`'s findings — margin, payback,
 * incentives, the things that matter once a job is priced. The form's chat is
 * the underwriting side, and the customer's own words for what it is for were
 * "you might have forgotten the line item". So these are GAPS: the sheet is
 * incomplete in a way that will quietly produce a wrong number rather than an
 * error.
 *
 * Pure, so it can be tested without a browser, and so the form can recompute
 * it on every keystroke without touching the server.
 */

import {
  type ChargeLine,
  DUPLICATE_MATERIAL_HEADLINE,
  duplicateMaterialDetail,
  findDuplicateMaterial,
} from "@/lib/duplicateMaterial";
import {
  computeQuote,
  type CalcSettings,
  effectivePricingSettings,
} from "@/lib/pricing";
import {
  BUDGET_FIELDS,
  BUDGET_KEYS,
  BUDGET_LABEL,
  projectLineItems,
} from "@/lib/sheetModel";
import {
  dismissalKey,
  findOutliers,
  type HistoryLookup,
  isDismissed,
  type SheetRowValues,
} from "@/lib/outlierChecks";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

const INSIGHT_USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Wording that means the line gives money BACK to the customer.
 *
 * A budget and an additional item are both charges by construction — the
 * projection adds them to the subtotal — so one named like a credit is
 * almost certainly the wrong sign. Q-00004 carries "Utility incentive/bonus
 * eligible (by 9/30/25)" at **+$24,349.65** while its incentive row reads
 * "—": the customer is being charged for their own rebate, twice over.
 */
export const CREDIT_WORDS = /incentive|rebate|discount|credit|deduction/i;

/**
 * A job-wide line named like a credit that is adding to the customer's bill.
 *
 * Exported because the Manager View counts the same thing across the whole
 * workspace — the per-project insight becomes a management number — and a
 * second copy of the rule there would drift from this one. The predicate,
 * not just the pattern: "named like a credit" and "charging for it" are both
 * halves of the finding, and a caller that tested only the regex would flag
 * every correctly-negative rebate line on the page.
 */
export function isCreditWordCharge(
  label: string | null | undefined,
  amount: number,
): boolean {
  if (!label) return false;
  return amount > 0 && CREDIT_WORDS.test(label);
}

export type SheetInsight = {
  id: string;
  tone: "warning" | "opportunity" | "info" | "problem";
  headline: string;
  detail: string;
  /**
   * Present when the finding is about one cell and can be acted on.
   *
   * A warning that cannot be checked gets ignored, and then so do the real
   * ones — so an actionable finding carries the row it is about, the figure
   * it suggests instead, the key a dismissal is remembered under, and a
   * project that can be opened to see where the evidence came from.
   */
  action?: {
    rowId: string;
    field: string;
    entered: number;
    suggested: number | null;
    dismissKey: string;
    evidenceProjectId: number | null;
    evidenceProjectName: string | null;
  };
};

/**
 * Every job-wide charge on the sheet, labelled the way the quote prints it.
 *
 * One list because two different checks need it — a line named like a credit
 * and a line that restates the grid's material cost — and a second copy of
 * this loop is a second place for the two to disagree about what counts as a
 * charge. A budget's own label is fixed, so the wording somebody actually
 * typed is in its note, and the quote prints both.
 */
function chargeLines(sheet: DraftPayload): ChargeLine[] {
  const lines: ChargeLine[] = [];
  for (const key of BUDGET_KEYS) {
    const amount = Number(sheet[BUDGET_FIELDS[key].amount] ?? 0);
    if (!(amount > 0)) continue;
    const notes = String(sheet[BUDGET_FIELDS[key].notes] ?? "").trim();
    lines.push({
      id: `budget:${key}`,
      label: notes ? `${BUDGET_LABEL[key]} — ${notes}` : BUDGET_LABEL[key],
      amount,
    });
  }
  for (const item of sheet.additionalItems ?? []) {
    const amount = Number(item.amount ?? 0);
    const label = item.label?.trim();
    if (!label || !(amount > 0)) continue;
    lines.push({ id: `additional:${item.id}`, label, amount });
  }
  return lines;
}

/**
 * How close an entered cost has to be to a neighbour's sell price before it is
 * worth asking about. A few percent, so a figure that has been rounded or
 * nudged by a dollar still trips it.
 */
const SELL_PRICE_TOLERANCE = 0.02;

/** How many examples a single insight spells out before it starts counting. */
const SELL_PRICE_EXAMPLES = 3;

type SellPriceMatch = {
  /** The row whose Material Cost looks like it has already been marked up. */
  row: { description: string; cost: number };
  /** The row whose cost × markup it matches. */
  source: { description: string; cost: number; markupPct: number };
};

/**
 * Rows whose entered cost looks like another row's SELL price.
 *
 * The failure this is watching for has no arithmetic signature at all. On the
 * reported project every Material Cost was the previous version's Material
 * Sell — 100 → 115, 72 → 82.80, 115 → 132.25 — pasted one column across. The
 * grid and the quote both marked those up again and agreed perfectly with
 * each other, so the totals could not give it away; the only trace left in
 * the data is that one row's cost is exactly another row's cost × markup,
 * because the original list happened to contain that same ratio.
 *
 * **It cannot prove anything, and the wording must not pretend otherwise.**
 * A correctly-costed sheet containing a $100 fixture and a $115 one at 15%
 * trips this too, and that is a perfectly ordinary pair of fixtures. So it
 * is a warning that asks, exactly like the credit-worded charge below: the
 * cost of being asked is a glance, and the cost of not being asked is a
 * customer quoted 15% over.
 */
function pastedSellPriceRows(
  rows: { description?: string; materialCost?: unknown; markupPct?: unknown }[],
): SellPriceMatch[] {
  const priced = rows
    .map((r) => ({
      description: r.description?.trim() || "this line",
      cost: Number(r.materialCost ?? 0),
      markupPct: Number(r.markupPct ?? 0),
    }))
    .filter((r) => r.cost > 0 && Number.isFinite(r.cost));

  const out: SellPriceMatch[] = [];
  for (const candidate of priced) {
    for (const source of priced) {
      // A row cannot be evidence about itself, and a 0% markup makes every
      // sell price identical to its own cost — which would flag every pair
      // of lines that happen to cost the same.
      if (source === candidate || !(source.markupPct > 0)) continue;
      const sell = source.cost * (1 + source.markupPct / 100);
      if (Math.abs(candidate.cost - sell) <= sell * SELL_PRICE_TOLERANCE) {
        out.push({ row: candidate, source });
        break;
      }
    }
  }
  return out;
}

/**
 * The gaps in this sheet, worst first.
 *
 * Every one of these is a case where the arithmetic still works and the
 * answer is still wrong — which is exactly the kind of thing nobody notices
 * until a customer does.
 */
export function sheetInsights(
  sheet: DraftPayload,
  workspace: CalcSettings | null | undefined,
  /**
   * What this workspace has quoted before, for the typo checks.
   *
   * Optional, and absent means those checks simply do not run — a brand-new
   * workspace has nothing to compare against, and guessing would be worse
   * than silence. The two checks that need no history (an impossible
   * wattage, and one sheet disagreeing with itself) run either way.
   */
  history?: HistoryLookup,
): SheetInsight[] {
  const out: SheetInsight[] = [];
  const rows = (sheet.rows ?? []).filter(
    (r) => r.description?.trim() && Number(r.qty) > 0,
  );
  if (rows.length === 0) {
    return [
      {
        id: "sheet-empty",
        tone: "info",
        headline: "Nothing priced yet",
        detail:
          "Add a fixture line — or paste a schedule straight from a spreadsheet — and I can help check it over.",
      },
    ];
  }

  const isLaborOnly = sheet.materialMode === "labor_only";

  /**
   * Missing wattage.
   *
   * The count comes from the pricing engine rather than being recounted
   * here, so this insight and the quote's "wattage missing on 12 of 40
   * lines" caveat can never disagree about how many there are.
   */
  if (workspace) {
    const summary = computeQuote(
      projectLineItems(sheet) as never,
      effectivePricingSettings(workspace, {
        energyRatePerKwh: sheet.energyRatePerKwh,
        annualOperatingHours: sheet.annualOperatingHours,
        incentivePerWatt: sheet.incentivePerWatt,
        salesTaxPct: sheet.salesTaxPct,
        taxMode: sheet.taxMode,
      }),
      isLaborOnly ? "labor" : "turnkey",
    );
    if (summary.linesMissingWattage > 0) {
      out.push({
        id: "sheet-missing-wattage",
        tone: summary.allWattageMissing ? "problem" : "warning",
        headline: `Wattage missing on **${summary.linesMissingWattage} of ${summary.fixtureLineCount}** fixture lines`,
        detail: summary.allWattageMissing
          ? "With no before/after wattage the quote can't show a load reduction, an energy saving or a watt-based incentive at all — it says so rather than printing a zero."
          : "Those lines contribute nothing to the load reduction or the incentive, so both figures are understated. Tell me the wattages and I'll fill them in.",
      });
    }
  }

  /** Material at zero on a job that is supposed to supply it. */
  if (!isLaborOnly) {
    const noMaterial = rows.filter((r) => !(Number(r.materialCost) > 0));
    if (noMaterial.length > 0) {
      out.push({
        id: "sheet-zero-material",
        tone: "warning",
        headline: `**${noMaterial.length}** of ${rows.length} lines have no material cost`,
        detail:
          "This is a material-supply job, so a line with $0 material is either labour-only work priced on the wrong job type, or a cost nobody has entered yet.",
      });
    }

    /**
     * A material cost that looks like it has already been marked up.
     *
     * One insight for the whole sheet rather than one per row: this is a
     * single question about how the column was filled in, and asking it
     * eleven times would read as eleven problems.
     */
    const pasted = pastedSellPriceRows(rows);
    if (pasted.length > 0) {
      const examples = pasted
        .slice(0, SELL_PRICE_EXAMPLES)
        .map(
          (m) =>
            `**${m.row.description}** at ${INSIGHT_USD.format(m.row.cost)} is exactly **${m.source.description}**'s ${INSIGHT_USD.format(m.source.cost)} plus its ${m.source.markupPct}% markup`,
        );
      const more = pasted.length - examples.length;
      out.push({
        id: "sheet-cost-looks-like-sell",
        tone: "warning",
        headline: `Material cost on **${pasted.length}** ${pasted.length === 1 ? "line" : "lines"} may already include the markup`,
        detail: `${examples.join("; ")}${more > 0 ? `; and ${more} more` : ""}. That is what a sheet looks like when the Material Sell column has been pasted into Material cost/ea — and if it has, the quote is marking the same money up twice. It can also be a coincidence between two genuinely different fixtures, so this is only worth a look, not a change.`,
      });
    }
  }

  /** A labour rate of zero prices every minute at nothing. */
  if (!(Number(sheet.internalLaborRate) > 0)) {
    const withMinutes = rows.filter((r) => Number(r.laborMinutes) > 0).length;
    out.push({
      id: "sheet-no-labor-rate",
      tone: "problem",
      headline: "Internal labour rate is **$0/hr**",
      detail:
        withMinutes > 0
          ? `${withMinutes} line${withMinutes === 1 ? "" : "s"} carry install minutes, and every one of them is priced at nothing until the rate is set.`
          : "Labour is minutes × rate, so nothing will be charged for install time until this is set.",
    });
  }

  /**
   * A line named like a credit that is actually adding to the total.
   *
   * Deliberately a warning and nothing more — the sign is never flipped.
   * A positive "rebate" line is occasionally right (a rebate the customer
   * is being billed for and will reclaim themselves), and silently negating
   * somebody's figure is a worse failure than printing it. So it asks.
   */
  const charges = chargeLines(sheet);
  const creditish = charges.filter((line) =>
    isCreditWordCharge(line.label, line.amount),
  );
  for (const row of creditish) {
    const money = INSIGHT_USD.format(row.amount);
    out.push({
      id: `sheet-credit-as-charge:${row.id}`,
      tone: "warning",
      headline: `${row.label} is a charge, not a credit`,
      detail: `${row.label} adds ${money} to the customer's total. Did you mean −${money}?`,
    });
  }

  /**
   * The grid's material cost, charged again as a job-wide line.
   *
   * Skipped entirely on a labor-only job: `computeQuote` charges no material
   * there, so a materials line is the ONLY place it is billed and is correct
   * rather than duplicated.
   */
  if (!isLaborOnly) {
    const materialTotal = rows.reduce(
      (sum, r) => sum + Number(r.materialCost ?? 0) * Number(r.qty ?? 0),
      0,
    );
    for (const finding of findDuplicateMaterial(
      charges,
      materialTotal,
      rows.flatMap((r) => [r.ledRetrofit, r.description]),
    )) {
      out.push({
        id: `sheet-duplicate-material:${finding.line.id}`,
        tone: "warning",
        headline: DUPLICATE_MATERIAL_HEADLINE,
        detail: duplicateMaterialDetail(finding, (n) => INSIGHT_USD.format(n)),
      });
    }
  }

  /** Incentives switched on with no rate to apply. */
  if (sheet.incentivesEnabled) {
    const rate =
      sheet.incentivePerWatt != null
        ? Number(sheet.incentivePerWatt)
        : Number(workspace?.incentivePerWatt ?? 0);
    const manual = rows.some((r) => Number(r.incentivePerFixture) > 0);
    if (!(rate > 0) && !(Number(sheet.incentiveAmount) > 0) && !manual) {
      out.push({
        id: "sheet-incentives-no-rate",
        tone: "opportunity",
        headline: "Incentives are on, but there's no rate to apply",
        detail:
          "Set a $/watt rate for this project, a whole-job incentive amount, or a per-fixture rebate — otherwise the quote credits nothing and the switch has no effect.",
      });
    }
  }

  /**
   * Figures that look like typos, measured against the workspace's own
   * history. Last, because they are the most specific — and capped, because
   * a sheet pasted from a spreadsheet with a column in the wrong place
   * could otherwise produce one per row and bury everything above.
   */
  out.push(...outlierInsights(sheet, rows, history));

  return out;
}

/**
 * How many outlier findings are shown before "show all".
 *
 * Three. Twenty warnings is the same as none, and the ordering is by money
 * at stake, so the three shown are the three worth looking at.
 */
export const MAX_OUTLIER_INSIGHTS = 3;

function outlierInsights(
  sheet: DraftPayload,
  rows: DraftGridRow[],
  history: HistoryLookup | undefined,
): SheetInsight[] {
  const laborRate = Number(sheet.internalLaborRate) || 0;
  const entries: SheetRowValues[] = rows.map((row) => {
    const minutes = Number(row.laborMinutes) || 0;
    const material = Number(row.materialCost) || 0;
    const markup = Number(row.markupPct) || 0;
    return {
      row,
      qty: Math.max(0, Number(row.qty) || 0),
      values: {
        materialCost: material || null,
        laborMinutes: minutes || null,
        /**
         * The price per fixture this row produces, which is what history
         * holds a unit price as — not the raw cell, since a sheet may not
         * even have a Unit Price column of its own.
         */
        unitPrice:
          (minutes / 60) * laborRate +
            material * (1 + markup / 100) +
            (Number(row.miscCost) || 0) +
            (Number(row.recyclingCost) || 0) || null,
      },
    };
  });

  const found = findOutliers(entries, history ?? (() => null)).filter(
    (f) => !isDismissed(byId(rows, f.rowId) ?? blankRow(f.rowId), f),
  );

  return found.map((f) => ({
    id: f.id,
    tone: "warning" as const,
    headline:
      f.kind === "impossible-wattage"
        ? "A retrofit that saves no power"
        : f.kind === "within-sheet"
          ? "The same fixture, two prices"
          : f.kind === "line-total"
            ? "This may be a line total, not a per-fixture price"
            : f.kind === "decimal-slip"
              ? "This looks like a decimal point in the wrong place"
              : "A figure well outside the usual range",
    detail: f.message,
    action: {
      rowId: f.rowId,
      field: f.field,
      entered: f.entered,
      suggested: f.suggested,
      dismissKey: dismissalKey(f.field, f.entered),
      evidenceProjectId: f.evidenceProjectId,
      evidenceProjectName: f.evidenceProjectName,
    },
  }));
}

function byId(rows: DraftGridRow[], id: string): DraftGridRow | undefined {
  return rows.find((r) => r.id === id);
}

function blankRow(id: string): DraftGridRow {
  return { id, dismissedChecks: [] } as unknown as DraftGridRow;
}
