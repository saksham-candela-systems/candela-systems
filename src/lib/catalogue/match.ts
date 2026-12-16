/**
 * Matching drawing items to the shared equipment & materials library.
 *
 * Deterministic and conservative. A library record is only auto-selected when
 *   - its unit is compatible with the drawing row's unit,
 *   - no specification attribute contradicts the row (conductor material,
 *     size/rating, weatherproof vs indoor, emergency vs standard, voltage),
 *   - and it is clearly the best candidate.
 * Material prices and installation standards are matched INDEPENDENTLY: an
 * item can have an approved price but no labour standard, or vice versa.
 * Anything else stays reviewable. Unknown values stay `null` — never zero.
 */
import { canonicalUnit, sizeTokens, tokens } from "@/lib/takeoff/rates";

export type SpecAttributes = {
  conductor: "CU" | "AL" | null;
  environment: "WP" | "INDOOR" | null;
  emergency: boolean | null;
  sizes: string[];
  voltage: string[];
};

const WP =
  /\b(WP|W\/P|WEATHER\s*PROOF|WEATHERPROOF|WET\s*LOCATION|NEMA\s*3R|NEMA\s*4X?|OUTDOOR|EXTERIOR)\b/i;
const INDOOR = /\b(INDOOR|NEMA\s*1|INTERIOR|DRY\s*LOCATION)\b/i;
const EMERGENCY =
  /\b(EM|EMERG(ENCY)?|BATTERY\s*BACK\s*-?UP|EM\s*BATT(ERY)?|NIGHT\s*LIGHT|EGRESS)\b/i;
const NOT_EMERGENCY = /\b(NON[-\s]?EMERG(ENCY)?|STANDARD|NORMAL\s*POWER)\b/i;

export function specAttributes(raw: string): SpecAttributes {
  // "#600KCMIL" and "600 kcmil" are the same size.
  const text = raw.replace(/#\s?(\d+)\s?(KCMIL|MCM)\b/gi, "$1KCMIL");
  const up = ` ${text.toUpperCase()} `;
  const cu = /\b(CU|COPPER)\b/.test(up);
  const al = /\b(AL|ALUM(INUM|INIUM)?)\b/.test(up);
  const voltage = [
    ...new Set(
      [...up.matchAll(/\b(\d{3})(?:\/(\d{3}))?\s?V\b/g)].map((m) =>
        m[0].replace(/\s/g, ""),
      ),
    ),
  ];
  return {
    conductor: cu && !al ? "CU" : al && !cu ? "AL" : null,
    environment: WP.test(up) ? "WP" : INDOOR.test(up) ? "INDOOR" : null,
    emergency: NOT_EMERGENCY.test(up)
      ? false
      : EMERGENCY.test(up)
        ? true
        : null,
    sizes: sizeTokens(text).filter((s) => !/V$/.test(s)),
    voltage,
  };
}

/** Why two specs must not be treated as the same item; empty = compatible. */
export function specConflicts(a: SpecAttributes, b: SpecAttributes): string[] {
  const out: string[] = [];
  if (a.conductor && b.conductor && a.conductor !== b.conductor)
    out.push(`conductor ${a.conductor} vs ${b.conductor}`);
  if (a.environment && b.environment && a.environment !== b.environment)
    out.push(
      `${a.environment === "WP" ? "weatherproof" : "indoor"} vs ${b.environment === "WP" ? "weatherproof" : "indoor"}`,
    );
  // Emergency is asymmetric: an emergency row must never take a standard
  // price, and a standard row must never take an emergency one.
  if ((a.emergency === true) !== (b.emergency === true))
    out.push(
      a.emergency === true ? "emergency vs standard" : "standard vs emergency",
    );
  // Compare each dimension separately: a shared "2P" must not hide 100A vs 200A.
  const dim = (s: string) =>
    s.startsWith("#")
      ? "gauge"
      : s.includes("/")
        ? "fraction"
        : (s.match(/[A-Z]+$/)?.[0] ?? "n");
  const byDim = (l: string[]) => {
    const m = new Map<string, Set<string>>();
    for (const s of l) m.set(dim(s), (m.get(dim(s)) ?? new Set()).add(s));
    return m;
  };
  const da = byDim(a.sizes);
  const db = byDim(b.sizes);
  for (const [k, va] of da) {
    const vb = db.get(k);
    if (vb && ![...va].some((v) => vb.has(v)))
      out.push(`size/rating ${[...va].join(" ")} vs ${[...vb].join(" ")}`);
  }
  if (
    a.voltage.length &&
    b.voltage.length &&
    !a.voltage.some((v) => b.voltage.includes(v))
  )
    out.push(`voltage ${a.voltage.join(" ")} vs ${b.voltage.join(" ")}`);
  return out;
}

export function unitsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
) {
  const x = canonicalUnit(a);
  const y = canonicalUnit(b);
  return !!x && !!y && x === y;
}

export type LibraryPrice = {
  id: number;
  unit: string;
  unitCost: number | null;
  status: "approved" | "provisional" | "quote_required";
  supplier: string | null;
  effectiveDate: string | null;
  source: string | null;
  sourceRef: string | null;
};

export type LibraryLabor = {
  id: number;
  task: string;
  method: string | null;
  unit: string;
  hoursPerUnit: number | null;
  status: "approved" | "provisional";
  effectiveDate: string | null;
  source: string | null;
  sourceRef: string | null;
};

export type LibraryItem = {
  id: number;
  code: string;
  description: string;
  discipline: string | null;
  manufacturer: string | null;
  model: string | null;
  material: string | null;
  size: string | null;
  ratings: string | null;
  unit: string;
  aliases: string[];
  prices: LibraryPrice[];
  labor: LibraryLabor[];
};

export type MatchTarget = {
  /** Drawing tag / fixture type mark, e.g. "K" — matched to "Type 'K'". */
  tag?: string | null;
  description: string;
  unit: string;
  discipline?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  spec?: string | null;
};

export type MatchKind =
  | "exact_model"
  | "exact_description"
  | "alias"
  | "similar";

export type ItemCandidate = {
  itemId: number;
  code: string;
  description: string;
  unit: string;
  kind: MatchKind;
  score: number;
  conflicts: string[];
  unitOk: boolean;
};

export type CatalogueMatch = {
  /** "auto" only when one candidate is clearly right; otherwise reviewer decides. */
  status: "auto" | "ambiguous" | "none";
  item: ItemCandidate | null;
  candidates: ItemCandidate[];
  price: LibraryPrice | null;
  labor: LibraryLabor | null;
  /** Why price / labour did not auto-fill (shown to the reviewer). */
  priceIssue: string | null;
  laborIssue: string | null;
};

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9#/.]+/g, " ")
    .trim();

function itemSpecText(i: LibraryItem) {
  return [i.description, i.manufacturer, i.model, i.material, i.size, i.ratings]
    .filter(Boolean)
    .join(" ");
}

function targetText(t: MatchTarget) {
  return [t.description, t.manufacturer, t.model, t.spec]
    .filter(Boolean)
    .join(" ");
}

function similarity(a: string, b: string) {
  const x = new Set(tokens(a));
  const y = new Set(tokens(b));
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return (
    (inter / Math.min(x.size, y.size)) * 0.7 +
    (inter / new Set([...x, ...y]).size) * 0.3
  );
}

export function rankCandidates(
  t: MatchTarget,
  items: LibraryItem[],
): ItemCandidate[] {
  const tText = targetText(t);
  const tAttrs = specAttributes(tText);
  const tDesc = norm(t.description);
  const tModel = norm(t.model);
  const tag = t.tag
    ?.trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
  const tagRe = tag
    ? new RegExp(`\\bTYPE\\s*['"‘’]?${tag}['"‘’]?(?![A-Z0-9])`, "i")
    : null;
  const out: ItemCandidate[] = [];
  for (const i of items) {
    const conflicts = specConflicts(tAttrs, specAttributes(itemSpecText(i)));
    let kind: MatchKind | null = null;
    let score = 0;
    if (tModel && norm(i.model) === tModel) {
      kind = "exact_model";
      score = 1;
    } else if (tDesc && norm(i.description) === tDesc) {
      kind = "exact_description";
      score = 0.95;
    } else if (tDesc && i.aliases.some((a) => norm(a) === tDesc)) {
      kind = "alias";
      score = 0.9;
    } else if (
      tagRe &&
      [i.description, ...i.aliases].some((d) => tagRe.test(d))
    ) {
      kind = "alias";
      score = 0.92;
    } else {
      score = Math.max(
        similarity(tText, itemSpecText(i)),
        ...i.aliases.map((a) => similarity(tText, a)),
      );
      // Same conductor/conduit size surfaces as a candidate, never auto.
      const shared = tAttrs.sizes.filter((x) =>
        specAttributes(itemSpecText(i)).sizes.includes(x),
      );
      if (shared.length && !conflicts.length)
        score = Math.min(0.84, Math.max(0.5, score + 0.3));
      if (score >= 0.45) kind = "similar";
    }
    if (!kind) continue;
    if (t.discipline && i.discipline && t.discipline !== i.discipline)
      score -= 0.05;
    out.push({
      itemId: i.id,
      code: i.code,
      description: i.description,
      unit: i.unit,
      kind,
      score: Math.round(score * 1000) / 1000,
      conflicts,
      unitOk: unitsMatch(t.unit, i.unit),
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 6);
}

/** Newest approved record with a compatible unit; nothing else auto-fills. */
export function pickPrice(
  item: LibraryItem,
  unit: string,
): { price: LibraryPrice | null; issue: string | null } {
  const usable = item.prices.filter((p) => unitsMatch(p.unit, unit));
  if (!usable.length)
    return {
      price: null,
      issue: item.prices.length ? "No price in this unit" : "No price on file",
    };
  const approved = usable
    .filter((p) => p.status === "approved" && p.unitCost !== null)
    .sort((a, b) =>
      (b.effectiveDate ?? "").localeCompare(a.effectiveDate ?? ""),
    );
  if (approved.length) return { price: approved[0], issue: null };
  if (usable.some((p) => p.status === "quote_required"))
    return { price: null, issue: "Quote required" };
  return { price: null, issue: "Only provisional prices — approve one first" };
}

export function pickLabor(
  item: LibraryItem,
  unit: string,
): { labor: LibraryLabor | null; issue: string | null } {
  const usable = item.labor.filter((l) => unitsMatch(l.unit, unit));
  if (!usable.length)
    return {
      labor: null,
      issue: item.labor.length
        ? "No installation time in this unit"
        : "No installation time on file",
    };
  const approved = usable.filter(
    (l) => l.status === "approved" && l.hoursPerUnit !== null,
  );
  if (approved.length === 1) return { labor: approved[0], issue: null };
  if (approved.length > 1)
    return {
      labor: null,
      issue: `${approved.length} installation standards — pick the method`,
    };
  return {
    labor: null,
    issue: "Only provisional installation times — approve one first",
  };
}

export function matchCatalogue(
  t: MatchTarget,
  items: LibraryItem[],
): CatalogueMatch {
  const candidates = rankCandidates(t, items);
  const safe = candidates.filter((c) => c.unitOk && c.conflicts.length === 0);
  const best = safe[0];
  const second = safe[1];
  const exact = best && best.kind !== "similar";
  // An exact (model / description / alias / tag) hit is clear unless another
  // exact hit competes; a similarity hit needs a high score and a clear lead.
  const clear =
    best &&
    (exact
      ? !safe.slice(1).some((c) => c.kind !== "similar")
      : best.score >= 0.85 && (!second || best.score - second.score >= 0.15));
  if (!best || !clear) {
    return {
      status: candidates.length ? "ambiguous" : "none",
      item: null,
      candidates,
      price: null,
      labor: null,
      priceIssue: candidates.length
        ? "Choose the library item"
        : "Not in library",
      laborIssue: candidates.length
        ? "Choose the library item"
        : "Not in library",
    };
  }
  const item = items.find((i) => i.id === best.itemId)!;
  const p = pickPrice(item, t.unit);
  const l = pickLabor(item, t.unit);
  return {
    status: "auto",
    item: best,
    candidates,
    price: p.price,
    labor: l.labor,
    priceIssue: p.issue,
    laborIssue: l.issue,
  };
}

/** Hours → minutes, exactly once, without binary-float noise (0.029 h → 1.74). */
export function hoursToMinutes(hours: number): number {
  return Math.round(hours * 60 * 1e6) / 1e6;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export type LineCost = {
  materialTotal: number | null;
  laborHours: number | null;
  laborCost: number | null;
};

/**
 * material total = qty × unit cost; labour hours = qty × hours/unit;
 * labour cost = labour hours × the discipline's hourly rate.
 * Any unknown input leaves its result unknown (null) — never zero.
 */
export function lineCost(
  qty: number | null,
  unitCost: number | null,
  hoursPerUnit: number | null,
  hourlyRate: number | null,
): LineCost {
  const materialTotal =
    qty !== null && unitCost !== null ? r2(qty * unitCost) : null;
  const laborHours =
    qty !== null && hoursPerUnit !== null
      ? Math.round(qty * hoursPerUnit * 1e6) / 1e6
      : null;
  const laborCost =
    laborHours !== null && hourlyRate !== null
      ? r2(laborHours * hourlyRate)
      : null;
  return { materialTotal, laborHours, laborCost };
}

/** Reference workbook rates; used only when nothing is set for the project/workspace. */
export const DEFAULT_DISCIPLINE_RATES = {
  electrical: 81,
  fire_alarm: 77.67,
  communications: 77.67,
} as const;

/** What a takeoff row keeps once a library record is chosen (a snapshot). */
export type CatalogueSelection = {
  itemId: number;
  code: string;
  description: string;
  price: {
    id: number;
    unitCost: number | null;
    unit: string;
    status: string;
    supplier: string | null;
    effectiveDate: string | null;
    sourceRef: string | null;
  } | null;
  labor: {
    id: number;
    hoursPerUnit: number | null;
    unit: string;
    task: string;
    method: string | null;
    effectiveDate: string | null;
    sourceRef: string | null;
  } | null;
  /** True when the reviewer (not the matcher) confirmed it. */
  confirmed: boolean;
  /** "project" = project-only item, never written to the library. */
  scope: "library" | "project";
  selectedAt: string;
};
