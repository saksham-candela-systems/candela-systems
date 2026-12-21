/**
 * Estimate readiness — ONE typed blocker list shared by the server result,
 * the screen, the workbook formulas (BASE BID PRICE is blank while any
 * blocker is open) and every export (pure).
 *
 * A blocker means the complete/final bid cannot be stated. Known priced work
 * stays visible as the priced portion. Explicit zeros and recorded
 * not-applicable decisions are not blockers.
 */
import type { LightingResult } from "../lighting/types";
import type { BidResult } from "../bid/types";

export type BlockerKind =
  | "quote"
  | "scope"
  | "building"
  | "sheet_issue"
  | "view"
  | "responsibility"
  | "system"
  | "coverage"
  | "extraction"
  | "observation"
  | "quantity"
  | "rate";

export type Blocker = {
  kind: BlockerKind;
  /** Building code, or null for project-wide. */
  building: string | null;
  message: string;
  source: string | null;
};

type LineLike = {
  scope: string;
  building: string | null;
  qty: number | null;
  description: string;
  materialRate: number | null;
  hoursPerUnit: number | null;
  responsibility?: string;
  awaitingQuote?: { package: string; budgetPerUnit: number | null } | null;
  dwg?: string;
  qtyComplete?: boolean;
};

/** Blockers that come from the estimate lines themselves. */
export function lineBlockers(
  lines: LineLike[],
  buildings: string[],
): Blocker[] {
  const out: Blocker[] = [];
  const quotes = new Map<string, string[]>();
  for (const l of lines) {
    if (l.awaitingQuote && l.scope !== "UNRESOLVED") {
      const k = `${l.building}|${l.awaitingQuote.package}`;
      quotes.set(k, [...(quotes.get(k) ?? []), l.description]);
    }
    if (l.scope === "UNRESOLVED")
      out.push({
        kind: "scope",
        building: l.building,
        message: `"${l.description}" (${l.dwg ?? "?"}) is not assigned to BASE or an alternate`,
        source: l.dwg ?? null,
      });
    // A minimum ("at least N") keeps its known subtotal but the final
    // total cannot be stated until the rest is counted.
    if (l.qtyComplete === false && l.qty !== null && l.scope !== "UNRESOLVED")
      out.push({
        kind: "quantity",
        building: l.building,
        message: `"${l.description}" is a minimum (at least ${l.qty ?? "?"}) — part of its scope is unread or ambiguous`,
        source: l.dwg ?? null,
      });
    if (!buildings.includes(l.building ?? "") || l.building === "UNASSIGNED")
      out.push({
        kind: "building",
        building: null,
        message: `"${l.description}" has no established building`,
        source: l.dwg ?? null,
      });
  }
  for (const [k, items] of quotes) {
    const [building, pkg] = k.split("|");
    out.push({
      kind: "quote",
      building,
      message: `${pkg} package supply has no accepted vendor quote (${items.length} line${items.length === 1 ? "" : "s"}); historical budgets are provisional`,
      source: null,
    });
  }
  return out;
}

/** Blockers from the package/bid result (coverage, systems, issues…). */
export function resultBlockers(
  lighting: Pick<LightingResult, "coverage" | "observations" | "sheets">,
  bid: Pick<BidResult, "systems" | "responsibilities"> & {
    responsibilityConflicts?: {
      topic: string;
      subject: string;
      parties: string[];
    }[];
  },
): Blocker[] {
  const out: Blocker[] = [];
  const cov = lighting.coverage;
  if (cov) {
    for (const p of cov.problems)
      out.push({ kind: "coverage", building: null, message: p, source: null });
    for (const p of cov.extraction?.problems ?? [])
      out.push({
        kind: "extraction",
        building: null,
        message: p,
        source: null,
      });
  }
  for (const s of lighting.sheets ?? [])
    if (s.status === "unresolved")
      out.push({
        kind: "sheet_issue",
        building: s.building ?? null,
        message: `${s.sheet}: repeated sheet issue not resolved (${s.fileName} p.${s.page})`,
        source: `${s.fileName} p.${s.page}`,
      });
  for (const o of lighting.observations ?? [])
    if (o.kind !== "duplicate_view")
      out.push({
        kind:
          o.kind === "unlinked_enlarged" || o.kind === "ambiguous_view"
            ? "view"
            : "observation",
        building: null,
        message: `${o.sheet} ${o.tag}: ${o.why}`,
        source: o.sheet,
      });
  for (const sc of bid.systems ?? [])
    if (
      sc.status === "incomplete" ||
      (sc.status === "not_found" &&
        sc.selected &&
        sc.system !== "electrical" &&
        sc.system !== "lighting")
    )
      out.push({
        kind: "system",
        building: null,
        message: sc.why,
        source: null,
      });
  for (const c of bid.responsibilityConflicts ?? [])
    out.push({
      kind: "responsibility",
      building: null,
      message: `${c.topic} of ${c.subject.toLowerCase()}: ${c.parties.join(" vs ")}`,
      source: null,
    });
  // Same message from two sources counts once.
  const seen = new Set<string>();
  return out.filter((b) => {
    const k = `${b.kind}|${b.building}|${b.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function dedupeBlockers(list: Blocker[]): Blocker[] {
  const seen = new Set<string>();
  return list.filter((b) => {
    const k = `${b.kind}|${b.building}|${b.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
