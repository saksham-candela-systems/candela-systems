/**
 * src/lib/quickQuoteInstructions.ts
 *
 * Reading the parts of a Quick Quote request that are not fixture rows:
 *
 *   - `splitValidationNotes` separates job INPUTS from the user's own
 *     validation notes ("Expected", "Additional Validation", checklists).
 *     Validation text is never sent to extraction and never used to ground a
 *     price, so expected totals can't become lines, prices or instructions.
 *   - `financialInstructions` turns explicit statements ("Zero material
 *     markup", "No tax", …) into real pricing choices marked From you.
 *   - `expectedTotals` reads the user's stated figures so the review can
 *     report discrepancies after the quote is computed independently.
 *
 * Pure and deterministic.
 */

import { projectRates } from "@/lib/quickQuoteTables";
import {
  type AiExtraction,
  type QuickQuoteIntake,
  type QuickQuotePricing,
  groundExtraction,
  mergePricing,
  newId,
} from "@/lib/quickQuote";

const VALIDATION_HEADING =
  /^(?:\d+[.)]\s*)?(?:expected(?:\s+(?:results?|totals?|output|cost calculation|values|outcome))?|additional validation|validation(?:\s+(?:checklist|notes|steps))?|checklist|acceptance(?:\s+(?:checks|criteria))?|how to verify|verification)\s*:?$/i;

function bareLine(line: string): string {
  return line
    .replace(/^\s{0,3}(?:#{1,6}|>+)\s*/, "")
    .replace(/[*_`]+/g, "")
    .trim();
}

/**
 * Notes this app generated earlier ("Quick Quote request:" followed by the
 * request, then "Location as given:", "Additional costs:", …) are evidence
 * of a previous output, not new instructions. When a request carries them,
 * only the original request is kept — so an earlier, wrong "Freight: $500
 * per fixture" can never confirm itself.
 */
export function stripGeneratedNotes(request: string): string {
  const lines = request.split(/\r?\n/);
  const generatedHeader = /^\s*Quick Quote request:\s*$/i.test(lines[0] ?? "");
  const marker = lines.findIndex((l) => /^Location as given:\s/.test(l.trim()));
  if (!generatedHeader && marker < 0) return request;
  const start = generatedHeader ? 1 : 0;
  // Where the generated sections begin: the first of its own headings.
  const GENERATED =
    /^(Location as given:|Site:\s|Additional costs:\s*$|Requested format:|Based on previous quote|Sales tax: (?:none, as you stated|not yet confirmed|\d))/;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (
      GENERATED.test(lines[i].trim()) &&
      (i === 0 || lines[i - 1].trim() === "" || i === marker)
    ) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

/** Splits at the first validation heading; everything after it is notes. */
export function splitValidationNotes(request: string): {
  inputs: string;
  validation: string;
} {
  const lines = stripGeneratedNotes(request).split(/\r?\n/);
  const at = lines.findIndex((l) => {
    const b = bareLine(l);
    return b.length > 0 && b.length <= 60 && VALIDATION_HEADING.test(b);
  });
  if (at < 0) return { inputs: lines.join("\n"), validation: "" };
  return {
    inputs: lines.slice(0, at).join("\n").trimEnd(),
    validation: lines.slice(at).join("\n").trim(),
  };
}

export type FinancialInstructions = {
  pricing: Partial<QuickQuotePricing>;
  /** Instructions the pricing engine can't honor, phrased as questions. */
  unsupported: string[];
};

type MarkupCategory = "material" | "labor" | "misc";
export type MarkupReading = Partial<Record<MarkupCategory, number>> & {
  /** Questions for categories given two different values. */
  conflicts: string[];
};

const MARKUP = /\bmark[\s-]?ups?\b/;
const PCT = /(\d+(?:\.\d+)?)\s*(?:%|percent\b)/g;
const ZERO_MARKUP =
  /\b(?:no|zero|without(?:\s+any)?)\s+(?:[a-z./-]+\s+){0,3}?mark[\s-]?ups?\b|\bmark[\s-]?ups?\s*(?:[:=]|is|of)?\s*(?:none|zero)\b/;

function categoriesIn(clause: string): MarkupCategory[] {
  // "Misc. materials" is miscellaneous, never material.
  if (/\b(misc\w*|miscellaneous)\b/.test(clause)) {
    return /\blabou?r\b/.test(clause) ? ["misc", "labor"] : ["misc"];
  }
  const out: MarkupCategory[] = [];
  if (/\bmaterials?\b/.test(clause)) out.push("material");
  if (/\blabou?r\b/.test(clause)) out.push("labor");
  return out;
}

/**
 * Markup instructions, read per cost category. Each clause's value applies
 * only to the categories that clause names; a clause that names none
 * ("Count it once with no markup") refers to the category of the statement
 * just before it on the same line, and only failing that is it a general
 * instruction. A general instruction fills only categories nobody stated
 * (material and labor — miscellaneous is always at cost unless stated).
 * Explicit zeros are values. Two different values for one category are a
 * conflict to ask about, never silently resolved.
 */
export function markupByCategory(inputs: string): MarkupReading {
  const specific: Record<MarkupCategory, { v: number; text: string }[]> = {
    material: [],
    labor: [],
    misc: [],
  };
  const general: number[] = [];
  for (const rawLine of inputs.split(/\r?\n/)) {
    const line = rawLine
      .replace(/[*_`]+/g, "")
      .replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s*/, "")
      .toLowerCase();
    let prev: MarkupCategory[] = [];
    const clauses = line.split(/[!?](?=\s|$)|\.(?=\s|$)|[;,]/).flatMap((c) => {
      // Two values in one clause ("10% material markup and 0% labor
      // markup"): judge each half on its own.
      const n = (c.match(PCT) ?? []).length + (ZERO_MARKUP.test(c) ? 1 : 0);
      return n > 1 ? c.split(/\band\b|\bwith\b/) : [c];
    });
    for (const clause of clauses) {
      const cats = categoriesIn(clause);
      // A clause stating an amount ("material $90 per fixture") is a cost,
      // not the subject a later "no markup" refers back to.
      const subject = !/\$\s*\d/.test(clause);
      if (!MARKUP.test(clause)) {
        if (cats.length && subject) prev = cats;
        else if (!subject) prev = [];
        continue;
      }
      // A markup for one line ("markup on this line 20%") is a line value.
      if (
        /\b(?:this|that|each|the)\s+(?:line|row|item)\b|\bper[- ]line\b|\bon\s+(?:this|that)\b/.test(
          clause,
        )
      )
        continue;
      const pct = [...clause.matchAll(PCT)].map((m) => Number(m[1]));
      const value =
        pct.length > 0 ? pct[0] : ZERO_MARKUP.test(clause) ? 0 : null;
      if (value === null) {
        if (cats.length) prev = cats;
        continue;
      }
      const targets = cats.length ? cats : prev;
      if (targets.length === 0) general.push(value);
      for (const c of targets)
        specific[c].push({ v: value, text: clause.trim() });
      if (cats.length) prev = cats;
    }
  }
  const out: MarkupReading = { conflicts: [] };
  const LABEL: Record<MarkupCategory, string> = {
    material: "material",
    labor: "labor",
    misc: "miscellaneous",
  };
  for (const c of ["material", "labor", "misc"] as const) {
    const vals = [...new Set(specific[c].map((x) => x.v))];
    if (vals.length === 1) out[c] = vals[0];
    else if (vals.length > 1)
      out.conflicts.push(
        `Your request gives different ${LABEL[c]} markups (${vals.map((v) => `${v}%`).join(" and ")}). Which one applies?`,
      );
    else if (c !== "misc") {
      const g = [...new Set(general)];
      if (g.length === 1) out[c] = g[0];
      else if (g.length > 1)
        out.conflicts.push(
          `Your request gives different markups (${g.map((v) => `${v}%`).join(" and ")}). Which one applies, and to which costs?`,
        );
    }
  }
  return out;
}

export { projectRates } from "@/lib/quickQuoteTables";

/**
 * Explicit financial instructions in the user's own inputs. Only clear
 * statements count; anything else is left alone. Zero is a value, not
 * "missing".
 */
export function financialInstructions(inputs: string): FinancialInstructions {
  const t = inputs
    .toLowerCase()
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ");
  const pricing: Partial<QuickQuotePricing> = {};
  const unsupported: string[] = [];

  const markups = markupByCategory(inputs);
  if (markups.material !== undefined) {
    pricing.markupPct = markups.material;
    pricing.markupSource = "user";
  }
  if (markups.labor === 0) pricing.laborMarkupPct = 0;
  else if (markups.labor !== undefined)
    unsupported.push(
      `You asked for a ${markups.labor}% labor markup. Labor markup can't be applied yet, so labor is shown at base cost without it and the price is provisional. Your requested ${markups.labor}% is kept on this draft; it is not replaced with 0% and not added into the labor amounts.`,
    );
  if (markups.misc === 0) pricing.miscMarkupPct = 0;
  else if (markups.misc !== undefined)
    unsupported.push(
      `You asked for a ${markups.misc}% miscellaneous markup. Miscellaneous charges are added at cost here — include the markup in the amounts, or confirm 0%.`,
    );
  for (const c of markups.conflicts) unsupported.push(c);

  const rates = projectRates(inputs);
  if (Object.keys(rates).length > 0) pricing.rates = rates;

  if (
    /\b(?:no|zero|without)\s+(?:sales\s+)?tax(?:es)?\b|\b0(?:\.0+)?\s*%\s+(?:sales\s+)?tax\b|\b(?:sales\s+)?tax\s*(?:of|is|at|=|:)?\s*0(?:\.0+)?\s*%|\btax[- ]exempt\b/.test(
      t,
    )
  ) {
    pricing.salesTaxPct = 0;
    pricing.taxSource = "user";
  } else {
    const tax =
      /\b(?:sales\s+)?tax\s*(?:of|is|at|=|:)?\s*(\d+(?:\.\d+)?)\s*%/.exec(t);
    if (tax) {
      pricing.salesTaxPct = Number(tax[1]);
      pricing.taxSource = "user";
    }
  }

  // Inside a list like "no tax, incentives, or additional costs" the "no"
  // carries over to each item.
  // Judged per line and per sentence, so "No tax" / "No incentives" on
  // separate lines don't run together.
  const negated = new Set<string>();
  for (const sentence of inputs.toLowerCase().split(/\n|[.;]/)) {
    const m = /\bno\s+(.+)$/.exec(sentence.trim());
    if (!m) continue;
    for (const part of m[1].split(/,|\bor\b|\band\b|\bno\b/)) {
      if (part.trim()) negated.add(part.trim());
    }
  }
  const says = (re: RegExp) => [...negated].some((p) => re.test(p));
  if (
    says(/^(?:utility\s+)?(?:incentives?|rebates?)$/) ||
    /\b(?:without|zero)\s+incentives?\b/.test(t) ||
    // "$0 incentives or rebates", "Incentives/Rebates: $0", "do not apply any incentive"
    /\$\s*0(?:\.0+)?\s+(?:in\s+)?(?:incentives?|rebates?)\b/.test(t) ||
    /\b(?:incentives?|rebates?)(?:\s*(?:\/|or|and)\s*(?:incentives?|rebates?))?\s*[:=]\s*\$?\s*0(?:\.0+)?(?![.\d]*[1-9])(?!\s*\/)/.test(
      t,
    ) ||
    /\bdo not apply any incentives?\b/.test(t)
  ) {
    pricing.incentives = "none";
  }
  if (
    says(/^(?:additional|extra|other)\s+(?:costs?|charges?|items?)$/) ||
    /\b(?:without|zero)\s+additional\s+costs?\b/.test(t)
  ) {
    pricing.additionalCosts = "none";
  }
  return { pricing, unsupported };
}

export type ExpectedTotals = {
  fixtures: number | null;
  material: number | null;
  labor: number | null;
  total: number | null;
};

const money = (s: string | undefined) =>
  s ? Number(s.replace(/,/g, "")) : null;

/** The user's own expected figures, for comparison only. */
export function expectedTotals(validation: string): ExpectedTotals {
  const t = validation.replace(/\s+/g, " ");
  const amount = (re: RegExp) => money(re.exec(t)?.[1]);
  const fixtures =
    /total fixture (?:quantity|count) (?:is|=|:)\s*(\d[\d,]*)/i.exec(t)?.[1] ??
    /\b(\d[\d,]*)\s+fixtures\b/i.exec(t)?.[1];
  return {
    fixtures: fixtures ? Number(fixtures.replace(/,/g, "")) : null,
    material: amount(
      /(?:total material|material total)\s*(?:cost)?\s*(?:is|=|:)?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i,
    ),
    labor: amount(
      /(?:total labou?r|labou?r total)\s*(?:cost)?\s*(?:is|=|:)?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i,
    ),
    total: amount(
      /(?:proposal total|grand total|total proposal|quote total)\s*(?:is|=|:)?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i,
    ),
  };
}

/**
 * Everything after the model has answered: ground its reading in the user's
 * INPUTS only (never the validation notes), then apply explicit financial
 * instructions as real pricing. Shared by the server and the tests so they
 * exercise the same path.
 */
export function readExtraction(args: {
  request: string;
  clarifications: string[];
  context: string[];
  ai: AiExtraction;
}): QuickQuoteIntake {
  const { inputs } = splitValidationNotes(args.request);
  const source = [...args.context, inputs, ...args.clarifications].join("\n");
  const intake = groundExtraction(
    source,
    args.ai,
    args.clarifications.join("\n"),
  );

  const fromInputs = financialInstructions(
    [...args.context, inputs].join("\n"),
  );
  // Each clarification in order, so the latest statement about markup or
  // tax wins over an earlier one.
  const perClar = args.clarifications.map((c) => financialInstructions(c));
  const asPricing = (
    p: Partial<QuickQuotePricing>,
  ): QuickQuotePricing | undefined =>
    Object.keys(p).length === 0
      ? undefined
      : {
          markupPct: p.markupPct ?? null,
          markupSource: p.markupSource ?? "missing",
          salesTaxPct: p.salesTaxPct ?? null,
          ...(p.taxSource ? { taxSource: p.taxSource } : {}),
          ...(p.laborMarkupPct !== undefined
            ? { laborMarkupPct: p.laborMarkupPct }
            : {}),
          ...(p.miscMarkupPct !== undefined
            ? { miscMarkupPct: p.miscMarkupPct }
            : {}),
          ...(p.rates ? { rates: p.rates } : {}),
          ...(p.incentives ? { incentives: p.incentives } : {}),
          ...(p.additionalCosts ? { additionalCosts: p.additionalCosts } : {}),
        };
  // The model's grounded reading first, then explicit statements on top.
  let pricing = mergePricing(intake.pricing, asPricing(fromInputs.pricing));
  for (const c of perClar)
    pricing = mergePricing(pricing, asPricing(c.pricing));
  const unsupported = [
    ...fromInputs.unsupported,
    ...perClar.flatMap((c) => c.unsupported),
  ].map((question) => ({
    id: newId("qn"),
    field: "pricing",
    question,
    // Each is a pricing instruction the total can't honor yet.
    affectsPrice: true,
  }));
  return {
    ...intake,
    ...(pricing ? { pricing } : {}),
    questions: [...intake.questions, ...unsupported],
  };
}
