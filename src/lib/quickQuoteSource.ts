/**
 * src/lib/quickQuoteSource.ts
 *
 * Quick Quote step 3: use a previous quote as a source. Pure — shared by the
 * search service (ranking) and the review UI (preview + merge).
 *
 * Rules this module enforces, not the UI:
 *   - Ranking never selects. Every result needs preview + explicit apply.
 *   - The user's own values always win; a source only fills what is missing.
 *   - Historical prices are applied only with `usePrices` (explicit
 *     confirmation) and always carry their quote number and date.
 *   - An intake line that can't be tied to one source line must be mapped by
 *     the user before anything is applied.
 *   - Customer, address, approvals, signatures, sent status, chat history,
 *     taxes, incentives, energy rates and markup are never read from here.
 *   - `applySourcePlan` returns a NEW intake; the input is never mutated, so
 *     cancelling (not calling it) leaves the intake exactly as it was.
 */

import {
  type Cost,
  type QuickQuoteIntake,
  type QuickQuoteLine,
  type QuoteOrigin,
  newId,
  withUnitQuestions,
} from "@/lib/quickQuote";

export type SourceLine = {
  /** Stable key within the quote (sheet row id, or `li-<id>`). */
  key: string;
  description: string;
  ledRetrofit: string | null;
  qty: number;
  /** Material COST per fixture, before markup. */
  materialCostPer: number | null;
  /** Labor charged per fixture. */
  laborCostPer: number | null;
};

/** One previous quote, as the search service returns it. */
export type SourceQuoteRow = {
  quoteId: number;
  projectId: number;
  quoteNumber: string;
  projectName: string;
  /** Shown to identify the quote only — never copied. */
  customer: string;
  model: "turnkey" | "labor";
  scope: string | null;
  date: string;
  dateLabel: "sent" | "created";
  lines: SourceLine[];
  /** Pricing assumptions on the source that will NOT be inherited. */
  notInherited: string[];
};

export type SourceCandidate = SourceQuoteRow & {
  score: number;
  reasons: string[];
  differences: string[];
};

export type SourceSearch = {
  candidates: SourceCandidate[];
  /** A quote number the user named, if any. */
  requestedNumber: string | null;
  /** More than one candidate matched a name/number: the user must choose. */
  ambiguous: boolean;
  message: string | null;
};

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

const STOP = new Set(
  "a an and the of for to in on at by with from our my your their this that use using based like same similar last previous prior earlier old new quote quotes proposal proposals create make draft please job project fixtures fixture".split(
    " ",
  ),
);

export function tokens(text: string | null | undefined): Set<string> {
  return new Set(
    (text ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2 && !STOP.has(t)),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n / Math.min(a.size, b.size);
}

export function quoteNumberIn(text: string | null | undefined): string | null {
  const m = /\bQ-(\d+)\b|\bQ(\d{3,})\b/i.exec(text ?? "");
  return m ? `Q-${m[1] ?? m[2]}` : null;
}

const sameNumber = (a: string, b: string) =>
  a.replace(/^Q-?0*/i, "") === b.replace(/^Q-?0*/i, "");

const lineText = (l: SourceLine) => `${l.description} ${l.ledRetrofit ?? ""}`;

/** Best source line for an intake product, by name overlap. */
/** All the words that identify an intake line: replacement and existing fixture. */
function lineWords(l: QuickQuoteLine): string | null {
  const w = [l.product, l.existingFixture].filter(Boolean).join(" ");
  return w || null;
}

/** A source line split the way the costing sheet stores it. */
function pairOf(src: SourceLine): {
  existingFixture: string | null;
  product: string;
} {
  return src.ledRetrofit?.trim()
    ? { existingFixture: src.description, product: src.ledRetrofit.trim() }
    : { existingFixture: null, product: src.description };
}

function bestLineFor(product: string, lines: SourceLine[]) {
  const pt = tokens(product);
  let best: { line: SourceLine; sim: number } | null = null;
  for (const l of lines) {
    const sim = overlap(pt, tokens(lineText(l)));
    if (sim > (best?.sim ?? 0)) best = { line: l, sim };
  }
  return best;
}

function score(intake: QuickQuoteIntake, row: SourceQuoteRow) {
  const reasons: string[] = [];
  const differences: string[] = [];
  let s = 0;

  const wantModel =
    intake.scope.value === "labor_only"
      ? "labor"
      : intake.scope.value === "turnkey"
        ? "turnkey"
        : null;
  if (wantModel && wantModel === row.model) {
    s += 1;
    reasons.push(
      `Same project type (${row.model === "labor" ? "labor-only" : "turnkey"})`,
    );
  } else if (wantModel) {
    differences.push(
      `Project type differs: this quote was ${row.model === "labor" ? "labor-only" : "turnkey"}`,
    );
  }

  const named = intake.lines.filter((l) => lineWords(l));
  for (const l of named) {
    const best = bestLineFor(lineWords(l) as string, row.lines);
    if (best && best.sim >= 0.5) {
      s += 3 * best.sim;
      reasons.push(
        `Has a similar line: “${best.line.description}” for ${l.product ?? l.existingFixture}`,
      );
      if (l.quantity !== null && l.quantity !== best.line.qty) {
        differences.push(
          `${l.product ?? l.existingFixture}: ${l.quantity} requested vs ${best.line.qty} on this quote`,
        );
      }
    } else {
      differences.push(`No line matching ${l.product ?? l.existingFixture}`);
    }
  }

  const wantQty = intake.lines.reduce((n, l) => n + (l.quantity ?? 0), 0);
  const haveQty = row.lines.reduce((n, l) => n + l.qty, 0);
  if (wantQty > 0 && haveQty > 0) {
    const ratio = Math.min(wantQty, haveQty) / Math.max(wantQty, haveQty);
    if (ratio >= 0.75) {
      s += ratio;
      reasons.push(`Similar size: ${haveQty} fixtures`);
    } else {
      differences.push(
        `Size differs: ${haveQty} fixtures on this quote vs ${wantQty} requested`,
      );
    }
  }

  const want = tokens(
    [...intake.requirements, intake.projectName.value ?? ""].join(" "),
  );
  const scopeSim = overlap(
    want,
    tokens(`${row.scope ?? ""} ${row.projectName}`),
  );
  if (scopeSim >= 0.34) {
    s += scopeSim;
    reasons.push("Similar scope or project description");
  }

  const extra = row.lines.filter(
    (sl) =>
      !named.some(
        (l) => overlap(tokens(lineWords(l)), tokens(lineText(sl))) >= 0.5,
      ),
  );
  if (named.length > 0 && extra.length > 0) {
    differences.push(
      `${extra.length} other line${extra.length > 1 ? "s" : ""} on this quote: ${extra
        .slice(0, 3)
        .map((l) => l.description)
        .join(", ")}${extra.length > 3 ? "…" : ""}`,
    );
  }
  return { score: s, reasons, differences };
}

/**
 * Ranks previous quotes for an intake. `query` may be a quote number, a name
 * (project/customer/product words), or empty for pure similarity.
 */
export function rankSourceQuotes(
  intake: QuickQuoteIntake,
  query: string,
  rows: SourceQuoteRow[],
  limit = 8,
): SourceSearch {
  const requestedNumber = quoteNumberIn(query);
  if (requestedNumber) {
    const hit = rows.filter((r) => sameNumber(r.quoteNumber, requestedNumber));
    if (hit.length === 0) {
      return {
        candidates: [],
        requestedNumber,
        ambiguous: false,
        message: `No quote numbered ${requestedNumber} was found.`,
      };
    }
    return {
      candidates: hit.map((r) => {
        const sc = score(intake, r);
        return {
          ...r,
          ...sc,
          reasons: [`Quote number ${r.quoteNumber}`, ...sc.reasons],
        };
      }),
      requestedNumber,
      ambiguous: hit.length > 1,
      message: null,
    };
  }

  const q = tokens(query);
  const scored: SourceCandidate[] = [];
  for (const r of rows) {
    const sc = score(intake, r);
    let nameScore = 0;
    if (q.size > 0) {
      const hay = tokens(
        `${r.projectName} ${r.customer} ${r.lines.map(lineText).join(" ")}`,
      );
      let hits = 0;
      for (const t of q) if (hay.has(t)) hits++;
      nameScore = hits / q.size;
      if (nameScore < 0.5) continue; // a typed name must actually match
      sc.reasons.unshift(`Matches “${query.trim()}”`);
    }
    const total = sc.score + nameScore * 4;
    if (total <= 0) continue;
    scored.push({ ...r, ...sc, score: total });
  }
  scored.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date));
  const candidates = scored.slice(0, limit);
  const ambiguous =
    q.size > 0 &&
    candidates.length > 1 &&
    candidates[1].score >= candidates[0].score * 0.8;
  return {
    candidates,
    requestedNumber: null,
    ambiguous,
    message:
      candidates.length === 0
        ? q.size > 0
          ? `No previous quotes match “${query.trim()}”.`
          : "No similar previous quotes were found."
        : ambiguous
          ? "Several quotes match. Preview the one you mean."
          : null,
  };
}

// ---------------------------------------------------------------------------
// Preview plan + merge
// ---------------------------------------------------------------------------

export type LineMappingPlan = {
  intakeLineId: string;
  label: string;
  /** Source line keys this intake line could be tied to. */
  options: string[];
  /** Pre-selected when exactly one source line clearly fits. */
  suggested: string | null;
  /** True when the user must choose (several possibilities, none clear). */
  needsChoice: boolean;
};

export type SourcePlan = {
  mappings: LineMappingPlan[];
  /** Source lines not tied to an intake line, offered for inclusion. */
  extraLines: SourceLine[];
  /** Include extra source lines by default only when the intake has none. */
  includeExtrasByDefault: boolean;
  /** Whether project type can be reused (intake has none yet). */
  canReuseScopeType: boolean;
  /** Prices on the source that would be offered (per fixture). */
  priceRows: {
    key: string;
    description: string;
    material: number | null;
    labor: number | null;
  }[];
  notInherited: string[];
};

export type SourceChoices = {
  /**
   * intakeLineId → a source line key, "separate" (keep it as its own line),
   * or null (not decided yet — blocks applying when the line needs a choice).
   */
  mappings: Record<string, string | null>;
  includeLines: string[];
  /** Explicit confirmation of historical prices. */
  usePrices: boolean;
  reuseScopeType: boolean;
};

export const SEPARATE = "separate";

export function buildSourcePlan(
  intake: QuickQuoteIntake,
  row: SourceQuoteRow,
): SourcePlan {
  const taken = new Set<string>();
  const mappings: LineMappingPlan[] = intake.lines.map((l, i) => {
    const label =
      l.product ??
      l.existingFixture ??
      `Line ${i + 1}${l.quantity !== null ? ` (${l.quantity})` : ""}`;
    const words = lineWords(l);
    if (words) {
      const best = bestLineFor(
        words,
        row.lines.filter((x) => !taken.has(x.key)),
      );
      const ok = best && best.sim >= 0.5 ? best.line.key : null;
      if (ok) taken.add(ok);
      return {
        intakeLineId: l.id,
        label,
        options: row.lines.map((x) => x.key),
        suggested: ok,
        needsChoice: false,
      };
    }
    // No product named: only an unambiguous single source line is suggested.
    const free = row.lines.filter((x) => !taken.has(x.key));
    const single =
      free.length === 1 && intake.lines.filter((x) => !x.product).length === 1;
    if (single) taken.add(free[0].key);
    return {
      intakeLineId: l.id,
      label,
      options: row.lines.map((x) => x.key),
      suggested: single ? free[0].key : null,
      needsChoice: !single && free.length > 0,
    };
  });
  return {
    mappings,
    extraLines: row.lines.filter((l) => !taken.has(l.key)),
    includeExtrasByDefault: intake.lines.length === 0,
    canReuseScopeType: intake.scope.value === null,
    priceRows: row.lines
      .filter((l) => l.materialCostPer !== null || l.laborCostPer !== null)
      .map((l) => ({
        key: l.key,
        description: l.description,
        material: row.model === "labor" ? null : l.materialCostPer,
        labor: l.laborCostPer,
      })),
    notInherited: row.notInherited,
  };
}

export function defaultChoices(plan: SourcePlan): SourceChoices {
  return {
    mappings: Object.fromEntries(
      plan.mappings.map((m) => [
        m.intakeLineId,
        m.suggested ?? (m.needsChoice ? null : SEPARATE),
      ]),
    ),
    includeLines: plan.includeExtrasByDefault
      ? plan.extraLines.map((l) => l.key)
      : [],
    usePrices: false,
    reuseScopeType: plan.canReuseScopeType,
  };
}

/** Problems that must be resolved before applying. Empty = can apply. */
export function choiceProblems(
  plan: SourcePlan,
  choices: SourceChoices,
): string[] {
  const out: string[] = [];
  for (const m of plan.mappings) {
    const v = choices.mappings[m.intakeLineId];
    if (v === null || v === undefined) {
      out.push(
        `Choose which source line “${m.label}” refers to, or keep it as its own line`,
      );
    }
  }
  const used = Object.values(choices.mappings).filter(
    (v): v is string => !!v && v !== SEPARATE,
  );
  if (new Set(used).size !== used.length) {
    out.push("Each source line can be tied to only one intake line");
  }
  return out;
}

function origin(row: SourceQuoteRow, line?: SourceLine): QuoteOrigin {
  return {
    quoteId: row.quoteId,
    quoteNumber: row.quoteNumber,
    date: row.date,
    dateLabel: row.dateLabel,
    ...(line ? { lineDescription: line.description } : {}),
  };
}

function historical(
  amount: number | null,
  row: SourceQuoteRow,
  line: SourceLine,
): Cost | null {
  if (amount === null) return null;
  return {
    amount,
    unit: "per_fixture",
    source: "previous_quote",
    origin: origin(row, line),
  };
}

/**
 * Merges the selected source into the intake. Returns a NEW intake; the
 * argument is not modified. Throws if `choiceProblems` is non-empty.
 */
export function applySourcePlan(
  intake: QuickQuoteIntake,
  row: SourceQuoteRow,
  plan: SourcePlan,
  choices: SourceChoices,
): QuickQuoteIntake {
  const problems = choiceProblems(plan, choices);
  if (problems.length) throw new Error(problems[0]);
  const byKey = new Map(row.lines.map((l) => [l.key, l]));
  const laborOnly =
    (intake.scope.value ??
      (choices.reuseScopeType
        ? row.model === "labor"
          ? "labor_only"
          : "turnkey"
        : null)) === "labor_only";

  const fillCost = (
    current: Cost,
    amount: number | null,
    line: SourceLine,
  ): Cost => {
    if (current.amount !== null) return current; // the user's value wins, unit and all
    if (!choices.usePrices) return current;
    return historical(amount, row, line) ?? current;
  };

  const lines: QuickQuoteLine[] = intake.lines.map((l) => {
    const key = choices.mappings[l.id];
    const src = key && key !== SEPARATE ? byKey.get(key) : undefined;
    if (!src) return { ...l };
    const pair = pairOf(src);
    return {
      ...l,
      existingFixture: l.existingFixture ?? pair.existingFixture,
      product: l.product ?? pair.product,
      productSource: l.product ? (l.productSource ?? "user") : "previous_quote",
      quantity: l.quantity ?? src.qty,
      quantitySource:
        l.quantity !== null ? (l.quantitySource ?? "user") : "previous_quote",
      material: laborOnly
        ? l.material
        : fillCost(l.material, src.materialCostPer, src),
      labor: fillCost(l.labor, src.laborCostPer, src),
      basedOn: origin(row, src),
    };
  });

  for (const key of choices.includeLines) {
    const src = byKey.get(key);
    if (!src || Object.values(choices.mappings).includes(key)) continue;
    const missing: Cost = { amount: null, unit: null, source: "missing" };
    lines.push({
      id: newId("line"),
      ...pairOf(src),
      productSource: "previous_quote",
      quantity: src.qty,
      quantitySource: "previous_quote",
      material:
        laborOnly || row.model === "labor"
          ? missing
          : fillCost(missing, src.materialCostPer, src),
      labor: fillCost(missing, src.laborCostPer, src),
      laborHours: { value: null, basis: null },
      basedOn: origin(row, src),
    });
  }

  const scope =
    intake.scope.value === null && choices.reuseScopeType
      ? {
          value:
            row.model === "labor"
              ? ("labor_only" as const)
              : ("turnkey" as const),
          source: "previous_quote" as const,
          origin: origin(row),
        }
      : intake.scope;

  return withUnitQuestions({
    ...intake,
    scope,
    lines,
    // Questions about lines the source answered are re-derived; others stay.
    questions: intake.questions.filter((q) => !/^lines\.\d+\./.test(q.field)),
    sourceQuote: {
      status: "applied",
      ref: intake.sourceQuote?.ref ?? null,
      quoteId: row.quoteId,
      projectId: row.projectId,
      quoteNumber: row.quoteNumber,
      projectName: row.projectName,
      date: row.date,
      dateLabel: row.dateLabel,
      pricesConfirmed: choices.usePrices,
    },
  });
}
