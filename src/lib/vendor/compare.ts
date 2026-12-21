/**
 * Vendor takeoff vs reviewed estimate scope (pure). Flags omissions,
 * substitutions, rating differences, quantity differences, unknown items,
 * expiry and unallocated coverage. Findings are review evidence — NOT an
 * authoritative semantic validation of the quote, and never a substitute
 * for accepted coverage validation in pricing.
 */
import type { EstimateLine } from "../takeoff/est/workbook";

export type VendorItem = {
  item: string | null;
  description: string;
  qty: number | null;
  unit: string | null;
  manufacturer: string | null;
  model: string | null;
  building: string | null;
  /** BASE / alternate id when the vendor states it. */
  scope?: string | null;
};

export type Discrepancy = {
  kind:
    | "omitted"
    | "substitution"
    | "rating"
    | "quantity"
    | "unknown_item"
    | "expired"
    | "unallocated"
    | "unmapped"
    | "no_vendor_takeoff";
  lineId: string | null;
  message: string;
};

const norm = (s: string | null | undefined) =>
  (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const normUnit = (u: string) => {
  const n = norm(u);
  return n === "LF" ? "FT" : n === "EACH" ? "EA" : n;
};
const ratings = (s: string) =>
  new Set(
    (
      s.toUpperCase().match(/\b\d+(?:\.\d+)?\s*(?:A|KVA|KW|V|W|K)\b/g) ?? []
    ).map((x) => x.replace(/\s/g, "")),
  );
/** Type tag from a definition key "building|schedule|TAG|issue". */
export const typeTag = (key: string | null | undefined): string => {
  const parts = (key ?? "").split("|");
  return parts.length >= 4 ? parts[parts.length - 2] : (parts.pop() ?? "");
};
const tagOf = (l: EstimateLine) => norm(typeTag(l.definitionKey));

export function compareQuote(opts: {
  scope: EstimateLine[];
  lineIds: string[];
  items: VendorItem[];
  validUntil: string | null;
  asOf: string;
  amount: number | null;
  allocations: { amount: number }[];
}): Discrepancy[] {
  const out: Discrepancy[] = [];
  const lines = opts.lineIds
    .map((id) => opts.scope.find((l) => l.id === id))
    .filter((l): l is EstimateLine => !!l);
  if (opts.validUntil && opts.validUntil < opts.asOf)
    out.push({
      kind: "expired",
      lineId: null,
      message: `quote validity ended ${opts.validUntil}`,
    });
  if (opts.amount !== null) {
    const a = opts.allocations.reduce((s, x) => s + x.amount, 0);
    if (Math.round(a * 100) !== Math.round(opts.amount * 100))
      out.push({
        kind: "unallocated",
        lineId: null,
        message: `$${(opts.amount - a).toFixed(2)} of $${opts.amount.toFixed(2)} not allocated to a building/scope`,
      });
  }
  if (!opts.items.length) {
    out.push({
      kind: "no_vendor_takeoff",
      lineId: null,
      message:
        "no vendor item list recorded — scope completeness cannot be compared (a quote amount is not proof of scope)",
    });
    return out;
  }
  // Group by building + scope + product identity (type tag / definition,
  // model, unit). Several vendor rows may map to one group (e.g. split
  // releases); a vendor row without a building that matches lines in more
  // than one building is an aggregate that needs explicit mapping.
  const ident = (l: EstimateLine) =>
    tagOf(l) || norm(l.model) || norm(l.description);
  const groups = new Map<string, EstimateLine[]>();
  for (const l of lines) {
    const k = [l.building, l.scope, ident(l), norm(l.unit)].join("|");
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const productMatch = (it: VendorItem, l: EstimateLine) =>
    (!!norm(it.item) && norm(it.item) === ident(l)) ||
    (!!norm(it.model) && !!norm(l.model) && norm(it.model) === norm(l.model));
  const unitOk = (it: VendorItem, l: EstimateLine) =>
    !it.unit || !l.unit || normUnit(it.unit) === normUnit(l.unit);
  const used = new Set<number>();
  const aggregate = new Set<number>();
  opts.items.forEach((it, i) => {
    if (it.building) return;
    const bs = new Set(
      lines.filter((l) => productMatch(it, l)).map((l) => l.building),
    );
    if (bs.size > 1) aggregate.add(i);
  });
  for (const ls of groups.values()) {
    const l0 = ls[0];
    const idxs: number[] = [];
    opts.items.forEach((it, i) => {
      if (aggregate.has(i)) return;
      if (it.building && norm(it.building) !== norm(l0.building)) return;
      if (it.scope && norm(it.scope) !== norm(l0.scope)) return;
      if (!productMatch(it, l0) || !unitOk(it, l0)) return;
      idxs.push(i);
    });
    if (!idxs.length) {
      if (opts.items.some((it, i) => aggregate.has(i) && productMatch(it, l0)))
        continue; // reported once as unmapped below
      out.push({
        kind: "omitted",
        lineId: l0.id ?? null,
        message: `"${l0.description}" (${l0.building} ${l0.scope}) is not in the vendor's list`,
      });
      continue;
    }
    for (const i of idxs) used.add(i);
    const its = idxs.map((i) => opts.items[i]);
    const want = ls.reduce<number | null>(
      (a, l) => (a === null || l.qty === null ? null : a + l.qty),
      0,
    );
    const got = its.reduce<number | null>(
      (a, it) => (a === null || it.qty === null ? null : a + it.qty),
      0,
    );
    if (got !== null && want !== null && got !== want)
      out.push({
        kind: "quantity",
        lineId: l0.id ?? null,
        message: `"${l0.description}" ${l0.building} ${l0.scope}: vendor ${got} vs reviewed ${want}`,
      });
    for (const it of its)
      if (l0.model && it.model && norm(l0.model) !== norm(it.model))
        out.push({
          kind: "substitution",
          lineId: l0.id ?? null,
          message: `"${l0.description}" ${l0.building}: vendor model ${it.model} vs specified ${l0.model}`,
        });
    const rs = ratings(`${l0.description} ${l0.detail}`);
    for (const it of its) {
      const rv = ratings(`${it.description} ${it.model ?? ""}`);
      const diff = [...rs].filter((r) => rv.size && !rv.has(r));
      if (diff.length)
        out.push({
          kind: "rating",
          lineId: l0.id ?? null,
          message: `"${l0.description}": specified ${diff.join(", ")} not matched by vendor (${[...rv].join(", ")})`,
        });
    }
  }
  opts.items.forEach((it, i) => {
    if (aggregate.has(i))
      out.push({
        kind: "unmapped",
        lineId: null,
        message: `vendor row "${it.item ?? ""} ${it.description}" (qty ${it.qty ?? "?"}) aggregates several buildings — map it to building/scope before scope can be declared complete`,
      });
    else if (!used.has(i))
      out.push({
        kind: "unknown_item",
        lineId: null,
        message: `vendor item "${it.item ?? ""} ${it.description}" does not match reviewed scope`,
      });
  });
  return out;
}

/**
 * Advisory only: false while the vendor list cannot show the scope is
 * complete (unmapped aggregate rows, omissions, no vendor list). Pricing
 * never uses this — accepted coverage validation decides.
 */
export function scopeDeclarable(d: Discrepancy[]): boolean {
  return !d.some((x) =>
    ["unmapped", "omitted", "no_vendor_takeoff", "unknown_item"].includes(
      x.kind,
    ),
  );
}
